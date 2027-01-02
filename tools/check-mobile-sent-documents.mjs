#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const mobile = path => read('phone/src/main/ets/mobile/Mobile' + path + '.ets');
const previewTypes = read('appstate/src/main/ets/model/AttachmentPreview.ets').replaceAll('export ', '');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const storage = read('appstate/src/main/ets/store/StoredDocument.ets');
const reader = mobile('SentDocument');
const shell = mobile('Shell');
const method = (s, name) => s.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'))[0];
const func = name => hub.match(new RegExp('^function ' + name + '\\([\\s\\S]*?^\\}', 'm'))[0];
async function verifyShareCache(source) {
  const dirs = [], removed = [], panels = [], timers = [];
  const cacheDir = '/private/cache';
  let owned = true, short = false, switchDoc = false, fail = false;
  let written;
  const previews = [];
  let previewAllowed = true;
  const context = {
    filePreview: {
      canPreview: async () => { if (!previewAllowed) owned = false; return true; },
      openPreview: async (_,info) => previews.push(info)
    },
    mimeTypeForName: () => 'test/document',
    fs: {
      OpenMode: {CREATE: 1, WRITE_ONLY: 2},
      mkdir: async path => dirs.push(path),
      rmdir: async path => removed.push(path),
      listFile: async () => ['unrelated','dshm-share-not-a-transfer',...dirs.map(path => path.split('/').pop())],
      open: async path => ({fd:path}),
      write: async (fd,data) => { written = data; if (switchDoc) owned=false; return data.byteLength - Number(short); },
      stat: async () => ({size:written.byteLength}), close: async () => {}
    },
    Date:{now:()=>clock}, fileUri:{getUriFromPath:path=>'file://'+path},
    util:{generateRandomUUID:()=> 'ec74b203-0f2d-479e-9e83-10000000000'+dirs.length},
    utd:{UniformDataType:{FILE:'general.file',IMAGE:'general.image'}},
    setTimeout: (fn,ms)=>timers.push({fn,ms}),
    systemShare:{
      SelectionMode:{SINGLE:1},SharePreviewMode:{DEFAULT:1},
      SharedData:class { constructor(record){this.record=record;} },
      ShareController:class { constructor(data){this.data=data;} async show(){if(fail)throw Error('panel');panels.push(this.data.record);} }
    }
  };
  let clock = 1800000000000;
  const api=runInNewContext(stripTypeScriptTypes(source.replace(/^import .*$/gm,'').replaceAll('export ','')+
    '\n({shareOriginal,pruneFileShares})'),context);
  const bytes=new Uint8Array([0,1,255]).buffer;
  const send=(name='样例 3.pdf',image=false)=>api.shareOriginal({cacheDir},name,bytes,()=>owned,image);
  for(const name of ['', '..', 'x/../f', 'a\\b', 'a\u202efdp.exe', 'f\n'])assert.equal(await send(name),false);
  assert.equal(dirs.length,0);
  assert.equal(await send(),true);
  assert.equal(await send(),true);
  assert.equal(written,bytes);
  assert.equal(panels[0].uri,'file://'+dirs[0]+'/样例 3.pdf');
  assert.notEqual(panels[0].uri,panels[1].uri);
  assert.equal(timers.length,2);
  assert.equal(removed.length,0);
  short=true; assert.equal(await send(),false); short=false;
  switchDoc=true; assert.equal(await send(),false); switchDoc=false;
  assert.equal(await send(),false); owned=true;
  fail=true; await assert.rejects(send(),/panel/);
  assert.deepEqual(removed,dirs.slice(2));
  assert.equal(panels.length,2);
  removed.length=0;
  await api.pruneFileShares(cacheDir);
  assert.deepEqual(removed,[]);
  clock+=3600001;
  await api.pruneFileShares(cacheDir);
  assert.deepEqual(removed,dirs);
  fail=false;
  assert.equal(await send('sample.png', true),true);
  assert.equal(panels[0].utd,'general.file');
  assert.equal(panels[2].utd,'general.image');
  assert.equal(panels[2].content,undefined);
  assert.equal(panels[2].uri,'file://'+dirs[dirs.length-1]+'/sample.png');
  const preview = () => api.shareOriginal({cacheDir}, 'chart.docx', bytes, () => owned, false, true);
  assert.equal(await preview(), true);
  assert.equal(previews[0].title, 'chart.docx');
  assert.equal(previews[0].mimeType, 'test/document');
  previewAllowed = false;
  assert.equal(await preview(), false);
  assert.equal(previews.length, 1);
  assert.equal(panels.length, 3, 'preview never opens a share panel');
}
await verifyShareCache(mobile('FileShare'));
if(process.argv.includes('--self-test')) {
  await assert.rejects(verifyShareCache(mobile('FileShare').replace('if (!current()) return false;\n    if (preview)','if (preview)')), assert.AssertionError);
}

async function verify(source, adapter) {
  const code = [previewTypes,adapter, 'const SESSION_DOCUMENT_REFS = new WeakMap();',
    func('attachmentLeaf'),func('messageAttachment'), 'class Hub {',
    ...['hasLocalDocument','ownsLocalDocument','loadLocalDocument','sessionImageContextCurrent'].map(n=>method(source,n)),
    '}','({Hub,messageAttachment,readStoredDocument})'].join('\n').replace(/^import .*$/gm,'').replaceAll('export ','');
  const bytes = Buffer.alloc(384000, 4);
  bytes.writeUInt32LE(371, 330000);
  const digest = createHash('sha256').update(bytes).digest('hex');
  let path = '/files/dsh/home/attachments/v1/files/'+digest.slice(0,2)+'/'+digest+'/sample.pdf';
  let opened=0, closed=0, badLink='', stale=false, wrongHash=false, switchSession=false;
  const stat = { isFile:()=>true, isDirectory:()=>true, size:bytes.length, ino:42 };
  const fs = {
    OpenMode: {READ_ONLY:0, NOFOLLOW:1},
    async lstat(name) { return {...stat,isSymbolicLink:()=>name===badLink}; },
    async open(name,flags) { opened++; assert.equal(name,path); assert.equal(flags,1); return {fd:4}; },
    async stat() { return {...stat,ino:stale ? 51 : 42}; },
    async read(_,buffer,{offset,length}) {
      if (switchSession) api.selectedSessionId='another';
      const count = Math.min(length,50000);
      new Uint8Array(buffer).set(bytes.subarray(offset,offset+count));
      if (wrongHash) new Uint8Array(buffer)[0]^=1;
      return count;
    },
    async close() { closed++; }
  };
  const cryptoFramework = { createMd(name) {
    assert.equal(name,'SHA256');
    const hash = createHash('sha256');
    return {async update({data}) {hash.update(data);}, async digest(){return {data:hash.digest()};}};
  }};
  const get = (o,k)=>o?.[k];
  const {Hub,messageAttachment,readStoredDocument} = runInNewContext(stripTypeScriptTypes(code),{
    fs,cryptoFramework,ArrayBuffer,Uint8Array,getRecord:get,getString:get,getNumber:get
  });
  const ref = {attachmentId:'sha256:'+digest,name:'sample.pdf',bytes:bytes.length};
  const file = messageAttachment('file',{attachment:ref});
  const user = {humanPrompt:true,userAttachments:[file]};
  const api = Object.assign(new Hub(),{mobileAttachmentScoped:true,unaryReady:true,mobileHostId:'',
    selectedSessionId:'owned',hostRevision:1,activity:{},conn:{getConfig:()=>({isLoopback:true})},trajectoryList:[user]});
  const load = () => api.loadLocalDocument(file,'/files');
  assert.ok(!JSON.stringify(file).includes(digest));
  assert.equal(api.hasLocalDocument(file),true);
  assert.deepEqual(Buffer.from(await load()),bytes);
  const replay = messageAttachment('file',{attachment:ref});
  const other = messageAttachment('file',{attachment:{...ref,attachmentId:'sha256:'+'1'.repeat(64)}});
  user.userAttachments = [replay];
  assert.equal(await load(), undefined);
  assert.deepEqual(Buffer.from(await api.loadLocalDocument(replay,'/files')), bytes);
  api.selectedSessionId = 'other';
  api.trajectoryList = [{ humanPrompt:true, userAttachments:[other] }];
  assert.equal(api.ownsLocalDocument(other), true);
  assert.equal(api.ownsLocalDocument(replay), false);
  assert.equal(await load(), undefined);
  api.selectedSessionId = 'owned';
  user.userAttachments = [file];
  api.trajectoryList = [user];
  assert.equal(await api.loadLocalDocument({...file},'/files'), undefined);
  for (const name of ['main.ets', 'Dockerfile', 'deploy.YAML', 'config.toml', 'notes.markdown', '.gitignore']) {
    assert.equal(api.hasLocalDocument(messageAttachment('file',{attachment:{...ref,name}})),true, name);
  }
  for(const bad of [{attachmentId:'invalid'},{name:'../sample.pdf'},{name:'a.lnk'},{bytes:16777217}]) {
    assert.equal(api.hasLocalDocument(messageAttachment('file',{attachment:{...ref,...bad}})),false);
  }
  for (const patch of [{mobileHostId:'remote'}, {conn:{getConfig:()=>({isLoopback:false})}}, {unaryReady:false},
    {mobileAttachmentScoped:false}, {trajectoryList:[]}, {trajectoryList:[{...user,internal:true}]},
    {trajectoryList:[{...user,humanPrompt:false}]}]) {
    const saved = {...api};
    Object.assign(api,patch);
    if (patch.mobileHostId) assert.equal(api.hasLocalDocument(file),false);
    assert.ok((await load()) === undefined);
    Object.assign(api,saved);
  }
  assert.equal(await readStoredDocument('/files',digest,'../sample.pdf',bytes.length,()=>true),undefined);
  assert.equal(opened,2);
  badLink = '/files/dsh/home/attachments';
  assert.ok((await load()) === undefined);
  badLink = path;
  assert.ok((await load()) === undefined);
  assert.equal(opened,2);
  badLink = '';
  stale = true;
  assert.ok((await load()) === undefined);
  stale = false;
  wrongHash = true;
  assert.ok((await load()) === undefined);
  wrongHash = false;
  switchSession = true;
  assert.ok((await load()) === undefined);
  assert.equal(closed,opened);
  switchSession = false;
  path = '/files/dsh/home/attachments/v1/objects/'+digest.slice(0,2)+'/'+digest;
  const preview = () => readStoredDocument('/files',digest,'image.png',bytes.length,()=>true,true);
  assert.deepEqual(Buffer.from(await preview()),bytes);
  badLink=path;
  assert.equal(await preview(),undefined);
  badLink='';
  wrongHash=true;
  assert.equal(await preview(),undefined);
  assert.equal(closed,opened);
}
function wiring(ui) {
  assert.ok(ui.includes('this.openSentDocument(file)'));
  assert.ok(ui.includes("this.sheet === 'sentDocument' && ticket === this.sentDocumentTicket"));
  assert.ok(ui.includes('this.hub.ownsLocalDocument(file)'));
  assert.ok(ui.includes('this.sessionInput === draft'));
  assert.ok(ui.includes('this.hub.loadLocalDocument(file, filesDir)'));
  assert.ok(reader.includes('this.bytes?.slice()'));
  assert.ok(reader.includes('this.document.current()'));
  assert.ok(reader.includes('readMatchLines: (matches: FileMatch[]): Promise<string> => this.readMatchLines(matches)'));
  assert.doesNotMatch(storage,/console\.|hilog|workspaceOriginal|fetch\(|writeSync|unlink/);
}
async function verifyActions(page) {
  const selected = [];
  const writes = [];
  const upload = [];
  let invalidate = false;
  const methods = ['openSentDocument','reuseSentDocument','saveDocumentBytes'].map(name=>method(page,name));
  const Panel = runInNewContext(stripTypeScriptTypes('class Actions {\n'+methods.join('\n')+'\n}\nActions'), {
    shareOriginal:async(ctx,name,buffer,active)=>{ if(active()) shared.push([name,buffer]); return true; },
    ArrayBuffer,$r:key=>key,mimeTypeForName:()=> 'application/pdf',
    picker:{DocumentViewPicker:class {
      async save(opts){ selected.push(opts.newFileNames[0]); if(invalidate) ui.sentDocumentTicket++; return ['chosen']; }
    }},
    writeExport:async(uri,data,valid)=>{ if(valid()) writes.push(uri); return true; },
    util:{Base64Helper:class{async encodeToString(bytes){return Buffer.from(bytes).toString('base64');}}}
  });
  const shared=[];
  const file = {kind:'file',name:'report.pdf',bytes:3};
  const payload = new Uint8Array([1,2,3]);
  const ui = Object.assign(new Panel(),{
    appForegroundActive:true, shareContext:()=>({}),
    composerSession:'a',composerHost:'',activeHostId:'',sessionInput:{text:'keep'},snap:{},sentDocumentTicket:0,
    hub:{ownsLocalDocument:f=>file===f, loadLocalDocument:async()=>payload,
      attachLocalFile:async(...args)=>{upload.push(args);return {ok:true};}},
    closeSheet(){this.sheet='';},showSheet(name){this.sheet=name;},
    getUIContext:()=>({getHostContext:()=>({filesDir:'/test'}),getPromptAction:()=>({showToast(){}})}),
    messageSessionCurrent(){return this.composerSession==='a';},archiveSendBlocked:()=>false,dictationActive:()=>false,
    editSessionInput(text){this.sessionInput.text=text;},syncEditor(){},noteSessionDraftAttachmentAdded(){}
  });
  ui.openSentDocument(file);
  const old = ui.sentDocument;
  assert.equal(await old.read(),payload);
  await old.share(payload);
  assert.deepEqual(shared,[[file.name,payload.buffer]]);
  ui.appForegroundActive=false; await old.share(payload); ui.appForegroundActive=true;
  await old.share(new Uint8Array([1]));
  await old.save(payload);
  assert.deepEqual(writes,['chosen']);
  invalidate=true;
  await old.save(payload);
  assert.equal(writes.length,1);
  assert.equal(selected.length,2);
  await old.share(payload);
  assert.equal(shared.length,1);
  assert.equal(old.insert('expired'),false);
  ui.openSentDocument(file);
  const busy = ui.sentDocument.reuse(payload);
  ui.composerSession='other';
  await busy;
  assert.equal(upload.length,0);
  assert.equal(ui.sentDocument.insert('foreign'),false);
  ui.composerSession='a';
  ui.openSentDocument(file);
  await Promise.all([ui.sentDocument.reuse(payload),ui.sentDocument.reuse(payload)]);
  assert.equal(upload.length,1);
  assert.deepEqual(upload[0],['report.pdf','AQID',3,'application/pdf']);
  ui.openSentDocument(file);
  assert.equal(ui.sentDocument.insert('answer'),true);
  assert.equal(ui.sessionInput.text,'keep\nanswer');
  assert.equal(ui.sentDocument.insert('duplicate'),false);
}
function verifySearchBridge(component) {
  const fn = component.match(/@Concurrent\s+function searchTextPages\([\s\S]*?^}/m);
  assert.ok(fn, '缺少 @Concurrent searchTextPages');
  const calls = [];
  const code = [fn[0].replace('@Concurrent',''),
    'function findTextPages(bytes, spans, term, matchCase, whole, pattern = false) {',
    '  calls.push({ spans, term, matchCase, whole, pattern });',
    "  if (!term) return '';",
    "  if (pattern) { try { new RegExp(term); } catch (_err) { return ''; } }",
    "  return JSON.stringify([{ row: 0, start: 0, end: 1 }]);",
    '}', '({ search: searchTextPages })'].join('\n');
  const { search } = runInNewContext(stripTypeScriptTypes(code), { calls });
  const bytes = new ArrayBuffer(4);
  assert.equal(search(bytes, '[]', 'l.st', true, false), '[{"row":0,"start":0,"end":1}]');
  assert.equal(calls[0].pattern, false);
  assert.equal(calls[0].matchCase, true);
  assert.equal(search(bytes, '[]', 'l.st', true, true, true), '[{"row":0,"start":0,"end":1}]');
  assert.equal(calls[1].pattern, true);
  assert.equal(calls[1].whole, true);
  assert.equal(search(bytes, '[]', '', false, false, true), '');
  assert.equal(calls[2].pattern, true);
  assert.equal(calls.length, 3);
}
async function verifyTextPreview(component) {
  assert.match(component, /@Concurrent\s+function searchTextPages\(bytes: ArrayBuffer, spans: string, term: string, matchCase: boolean, whole: boolean, pattern: boolean = false\): string \{\s*return findTextPages\(bytes, spans, term, matchCase, whole, pattern\);/);
  assert.match(component, /findAll: \(term: string, matchCase: boolean, whole: boolean, pattern: boolean = false\): Promise<FileMatch\[\] \| undefined> =>\s*this\.searchDocument\(term, matchCase, whole, pattern\),/);
  assert.match(component, /private async searchDocument\(term: string, matchCase: boolean, whole: boolean, pattern: boolean = false\): Promise<FileMatch\[\] \| undefined>/);
  assert.match(component, /new taskpool\.Task\(searchTextPages, data\.slice\(\)\.buffer, JSON\.stringify\(this\.ranges\), term, matchCase, whole, pattern\)/);
  verifySearchBridge(component);
  const matcherState = { calls: [], fail: false, throwError: false };
  const code = [previewTypes, component.slice(component.indexOf('function searchTextPages('), component.indexOf('export interface SentDocument')).replaceAll('@Concurrent',''),
    mobile('TextPages').replace(/^import .*$/gm,'').replace('@Concurrent','').replaceAll('export ',''),
    mobile('TextSearch').replace(/^import .*$/gm,'').replace('@Concurrent','').replaceAll('export ',''),
    `function matchingPageLines(bytes, spansJson, matchesJson) {
      const view = new Uint8Array(bytes);
      const spans = JSON.parse(spansJson);
      const matches = JSON.parse(matchesJson);
      matcherState.calls.push({ bytes: Array.from(view), spans, matches });
      if (view.length) view[0] = 127;
      if (matcherState.throwError) throw new Error('matcher');
      if (matcherState.fail) return '';
      return 'rows:' + matches.map((hit) => hit.row).join(',');
    }`,
    'class Reader {', 'matchEpoch: number = 0;', 'searchEpoch: number = 0;',
    'matchTask: taskpool.Task | undefined = undefined;', 'searchTask: taskpool.Task | undefined = undefined;',
    ...['searchDocument','cancelSearch','cancelMatchRead','readMatchLines','revealMatch','load','showTextPage','turnPage','aboutToDisappear','action','shareDocument','shareImage'].map(n=>method(component,n)),
    '}','({Reader,isDocumentAttachment})'].join('\n');
  let delay;
  let canceled = 0;
  let taskHook;
  class Task {
    static isCanceled() { return false; }
    constructor(fn, ...args) { this.args = args; this.run = () => fn(...args); }
  }
  const {Reader, isDocumentAttachment} = runInNewContext(stripTypeScriptTypes(code), {
    taskpool:{Task,execute:task=>{
      if (taskHook) {
        const held = taskHook(task);
        if (held !== undefined) return held;
      }
      return delay ? delay.promise : task.run();
    },cancel:task=>{
      canceled++;
      if (task) task.canceled = true;
    }},
    matcherState,
    PreviewKind:{ BINARY:'binary', MARKDOWN:'markdown', TEXT:'text' },
    util:{TextDecoder:{create:(charset,opts)=>({decodeToString:bytes=>new TextDecoder(charset,opts).decode(bytes)})}}
  });
  const load = async (name, raw) => {
    const data = Uint8Array.from(Buffer.from(raw));
    const view = Object.assign(new Reader(), {alive:true,loadEpoch:0,document:{name,size:data.length,current:()=>true,read:async()=>data}});
    await view.load();
    assert.equal(view.phase,'ready');
    assert.equal(view.bytes,data);
    return view.page;
  };
  let complete;
  let stillValid;
  const preview = Object.assign(new Reader(),{
    phase:'image',imageSource:'data:image/png;base64,EXAMPLE',alive:true,
    document:{current:()=>true,imageShare:(src,text,current)=>{
      assert.equal(src,preview.imageSource); assert.equal(text,'result');
      stillValid=current;
      return new Promise(resolve=>{complete=resolve;});
    }}
  });
  const sharing=preview.shareImage('result');
  assert.ok(stillValid());
  assert.equal(await preview.shareImage('duplicate'),false);
  preview.imageSource='';
  assert.equal(stillValid(),false);
  complete(true);
  assert.equal(await sharing,false);
  assert.equal(preview.imageBusy,false);
  const line = '中'.repeat(31) + 'QATEST\r\n';
  const raw = Uint8Array.from(Buffer.from(line.repeat(6000) + 'last'));
  const saved = [];
  const doc = {name:'big.log',size:raw.length,current:()=>true,read:async()=>raw,
    save:async data=>saved.push(data), reuse:async data=>saved.push(data)};
  const ui = Object.assign(new Reader(), {alive:true,loadEpoch:0,document:doc});
  await ui.load();
  assert.equal(ui.page.nextLine, 1001);
  assert.equal(ui.page.text,line.repeat(1000));
  ui.turnPage(3001);
  assert.equal(ui.page.startLine,1);
  ui.turnPage(1001);
  assert.equal(ui.page.startLine,1001);
  doc.current=()=>false;
  ui.turnPage(2001);
  assert.equal(ui.page.startLine,1001);
  doc.current=()=>true;
  for(let n=2001;n<=6001;n+=1000)ui.turnPage(n);
  assert.equal(ui.page.text,'last');
  assert.equal(ui.page.nextLine,undefined);
  ui.turnPage(5001);
  assert.equal(ui.page.text,line.repeat(1000));
  const shared=[];
  doc.share=async bytes=>shared.push(bytes);
  await ui.shareDocument();
  assert.equal(shared[0],raw,'share original bytes even when viewing an interior page');
  doc.current=()=>false; await ui.shareDocument(); doc.current=()=>true;
  ui.busy=true; await ui.shareDocument(); ui.busy=false;
  ui.document={...doc}; await ui.shareDocument(); ui.document=doc;
  assert.equal(shared.length,1);
  await ui.action(true); await ui.action(false);
  assert.equal(saved.length,2);
  assert.equal(saved[0],raw);
  assert.equal(saved[1],raw);
  const matches = await ui.searchDocument('last', true, true);
  assert.equal(matches.length,1);
  assert.equal(matches[0].row,6000);
  assert.equal(ui.revealMatch(matches[0].row),true);
  assert.equal(ui.page.startLine,6001);
  assert.equal(ui.revealMatch(0),true);
  assert.equal(ui.page.startLine,1);
  doc.current=()=>false;
  assert.equal(ui.revealMatch(6000),false);
  assert.equal(await ui.searchDocument('last',true,true),undefined);
  doc.current=()=>true;
  const late = delay = Promise.withResolvers();
  const oldQuery=ui.searchDocument('old',false,false);
  ui.cancelSearch();
  late.resolve('[]');
  assert.equal(await oldQuery,undefined);
  assert.equal(canceled,1);
  canceled=0;
  const first = delay = Promise.withResolvers();
  const stale = ui.load();
  await new Promise(setImmediate);
  ui.aboutToDisappear();
  assert.equal(canceled,1);
  ui.alive=true;
  delay = Promise.withResolvers();
  const latest = ui.load();
  await new Promise(setImmediate);
  const active = ui.indexTask;
  first.resolve('long');
  await stale;
  assert.equal(ui.indexTask,active);
  assert.equal(ui.phase,'loading');
  delay.resolve(active.run());
  await latest;
  assert.equal(ui.phase,'ready');
  assert.equal(ui.page.startLine,1);
  delay = undefined;
  for (const name of ['sample.Doc', 'sample.PPT']) {
    assert.equal(isDocumentAttachment(name), true);
    assert.equal((await load(name, 'not text')).kind, 'binary');
  }
  for (const bad of ['../x.doc', 'x.ppt.exe', 'a.zip','test.bin','f.js.exe','../a.ts','a\\file.md','https://host/a.yml','a\0.toml','x\n.txt']) {
    assert.equal(isDocumentAttachment(bad),false,bad);
  }
  for (const name of ['Main.ets','entry.tsx','data.json5','Dockerfile','.gitignore','index.html','icon.SVG','Makefile','config.toml']) {
    const value = await load(name, '\uFEFF中文\t<svg>\r\n');
    assert.equal(value.kind,'text',name);
    assert.equal(value.text,'中文\t<svg>\r\n',name);
  }
  assert.equal((await load('note.MARKDOWN','# test')).kind,'markdown');
  assert.equal((await load('max.rs','a'.repeat(524288))).kind,'text');
  for (const bytes of [[0xff,0x81], [65,0,66], [97,27,33], 'a'.repeat(524289)]) {
    const binary = await load('bad.py',bytes);
    assert.equal(binary.kind,'binary');
    assert.equal(binary.text,'');
  }
  assert.equal(matcherState.calls.length, 0);
  const hits = await ui.searchDocument('last', true, true);
  assert.equal(hits.length, 1);
  assert.equal(matcherState.calls.length, 0);
  assert.equal(await ui.readMatchLines(hits), 'rows:6000');
  assert.equal(matcherState.calls.length, 1);
  const recorded = JSON.parse(JSON.stringify(matcherState.calls[0]));
  assert.equal(recorded.bytes.length, raw.length);
  assert.equal(recorded.bytes[0], raw[0]);
  assert.deepEqual(recorded.spans, JSON.parse(JSON.stringify(ui.ranges)));
  assert.deepEqual(recorded.matches, JSON.parse(JSON.stringify(hits)));
  assert.equal(raw[0], 0xe4);
  assert.equal(ui.bytes, raw);
  assert.equal(ui.page.startLine, 1);
  const beforeGuards = matcherState.calls.length;
  assert.equal(await ui.readMatchLines([]), '');
  assert.equal(await ui.readMatchLines([{ row: -1, start: 0, end: 1 }]), '');
  const originalSize = doc.size;
  doc.size = 16777217;
  assert.equal(await ui.readMatchLines(hits), '');
  doc.size = originalSize;
  const originalBytes = ui.bytes;
  ui.bytes = undefined;
  assert.equal(await ui.readMatchLines(hits), '');
  ui.bytes = originalBytes;
  doc.current = () => false;
  assert.equal(await ui.readMatchLines(hits), '');
  doc.current = () => true;
  const keptDoc = ui.document;
  ui.document = Object.assign({}, doc);
  assert.equal(await ui.readMatchLines(hits), '');
  ui.document = keptDoc;
  assert.equal(matcherState.calls.length, beforeGuards);
  matcherState.fail = true;
  assert.equal(await ui.readMatchLines(hits), '');
  matcherState.fail = false;
  matcherState.throwError = true;
  assert.equal(await ui.readMatchLines(hits), '');
  matcherState.throwError = false;
  const gates = [];
  taskHook = task => {
    if (task.args.length !== 3) return undefined;
    const gate = Promise.withResolvers();
    gate.task = task;
    gates.push(gate);
    return gate.promise;
  };
  let cancelBase = canceled;
  const copyCancel = ui.readMatchLines(hits);
  const gateCancel = gates[0];
  assert.equal(gates.length, 1);
  ui.cancelSearch();
  assert.equal(gateCancel.task.canceled, true);
  assert.equal(canceled, cancelBase + 1);
  gateCancel.resolve('rows:6000');
  assert.equal(await copyCancel, '');
  assert.equal(ui.matchTask, undefined);
  const copySearch = ui.readMatchLines(hits);
  const gateSearch = gates[1];
  cancelBase = canceled;
  const newer = await ui.searchDocument('last', true, true);
  assert.equal(newer.length, 1);
  assert.equal(gateSearch.task.canceled, true);
  assert.equal(canceled, cancelBase + 1);
  gateSearch.resolve('rows:6000');
  assert.equal(await copySearch, '');
  const oldDoc = ui.document;
  const copyDoc = ui.readMatchLines(hits);
  const gateDoc = gates[2];
  ui.document = Object.assign({}, oldDoc);
  gateDoc.resolve('rows:6000');
  assert.equal(await copyDoc, '');
  ui.document = oldDoc;
  assert.equal(ui.matchTask, undefined);
  const copyOld = ui.readMatchLines(hits);
  const gateOld = gates[3];
  const copyNew = ui.readMatchLines(hits);
  const gateNew = gates[4];
  assert.equal(gateOld.task.canceled, true);
  gateOld.resolve('rows:6000');
  assert.equal(await copyOld, '');
  gateNew.resolve('rows:6000');
  assert.equal(await copyNew, 'rows:6000');
  assert.equal(ui.matchTask, undefined);
  const copyGone = ui.readMatchLines(hits);
  const gateGone = gates[5];
  cancelBase = canceled;
  ui.aboutToDisappear();
  assert.equal(gateGone.task.canceled, true);
  assert.equal(canceled, cancelBase + 1);
  gateGone.resolve('rows:6000');
  assert.equal(await copyGone, '');
  assert.equal(ui.matchTask, undefined);
  assert.equal(ui.bytes, undefined);
  assert.equal(ui.ranges.length, 0);
  taskHook = undefined;
  ui.alive = true;
  await ui.load();
  assert.equal(ui.phase, 'ready');
  assert.equal(await ui.readMatchLines(hits), 'rows:6000');
  const searchGates = [];
  taskHook = task => {
    if (task.args.length !== 6) return undefined;
    const gate = Promise.withResolvers();
    gate.task = task;
    searchGates.push(gate);
    return gate.promise;
  };
  const emptyQuery = ui.searchDocument('', true, false, true);
  assert.equal(searchGates.length, 0);
  assert.equal(await emptyQuery, undefined);
  cancelBase = canceled;
  const patternQuery = ui.searchDocument('l.st', true, true, true);
  assert.equal(searchGates.length, 1);
  const patternGate = searchGates[0];
  assert.equal(patternGate.task.args[2], 'l.st');
  assert.equal(patternGate.task.args[3], true);
  assert.equal(patternGate.task.args[4], true);
  assert.equal(patternGate.task.args[5], true);
  ui.cancelSearch();
  assert.equal(patternGate.task.canceled, true);
  assert.equal(canceled, cancelBase + 1);
  patternGate.resolve(JSON.stringify([{ row: 6000, start: 0, end: 4 }]));
  assert.equal(await patternQuery, undefined);
  const keptPatternDoc = ui.document;
  const switchedQuery = ui.searchDocument('l.st', false, false, true);
  assert.equal(searchGates.length, 2);
  const switchGate = searchGates[1];
  assert.equal(switchGate.task.args[5], true);
  ui.document = Object.assign({}, keptPatternDoc);
  switchGate.resolve(JSON.stringify([{ row: 6000, start: 0, end: 4 }]));
  assert.equal(await switchedQuery, undefined);
  ui.document = keptPatternDoc;
  const failedQuery = ui.searchDocument('l.st', false, false, true);
  assert.equal(searchGates.length, 3);
  searchGates[2].resolve('');
  assert.equal(await failedQuery, undefined);
  assert.equal(searchGates.length, 3);
  const patternHitQuery = ui.searchDocument('l.st', true, true, true);
  assert.equal(searchGates.length, 4);
  searchGates[3].resolve(JSON.stringify([{ row: 6000, start: 0, end: 4 }]));
  const patternHits = await patternHitQuery;
  assert.equal(patternHits.length, 1);
  assert.equal(await ui.readMatchLines(patternHits), 'rows:6000');
  const literalQuery = ui.searchDocument('last', true, true);
  assert.equal(searchGates.length, 5);
  const literalGate = searchGates[4];
  assert.equal(literalGate.task.args[5], false);
  literalGate.resolve(JSON.stringify([{ row: 6000, start: 0, end: 4 }]));
  const literalHits = await literalQuery;
  assert.equal(literalHits.length, 1);
  assert.equal(await ui.readMatchLines(literalHits), 'rows:6000');
  taskHook = undefined;
}
await verifyTextPreview(reader);
await verifyActions(shell);
await verify(hub,storage);
wiring(shell);
if (process.argv.includes('--self-test')) {
  for(const guard of ['fatal: true','BINARY_CONTROL_CHARS.test(text)','doc.size <= TEXT_PREVIEW_LIMIT_BYTES']) {
    await assert.rejects(verifyTextPreview(reader.replace(guard,guard === 'fatal: true' ? 'fatal: false' :
      guard.startsWith('doc.') ? 'true' : 'false')),assert.AssertionError);
  }
  for (const mutate of [
    s => s.replace('findTextPages(bytes, spans, term, matchCase, whole, pattern)', 'findTextPages(bytes, spans, term, matchCase, whole)'),
    s => s.replace('JSON.stringify(this.ranges), term, matchCase, whole, pattern)', 'JSON.stringify(this.ranges), term, matchCase, whole, false)'),
    s => s.replace('this.searchDocument(term, matchCase, whole, pattern),', 'this.searchDocument(term, matchCase, whole),'),
    s => s.replace("this.ranges.length || !term) return undefined;", "this.ranges.length) return undefined;")
  ]) {
    await assert.rejects(verifyTextPreview(mutate(reader)), assert.AssertionError);
  }
  assert.throws(()=>wiring(shell.replace('this.openSentDocument(file)','')));
  for(const value of ['!this.mobileHostId && ', 'item.humanPrompt === true && ']) {
    await assert.rejects(verify(hub.replaceAll(value,''),storage),assert.AssertionError);
  }
  await assert.rejects(verify(hub,storage.replace('actual === hash','true')),assert.AssertionError);
}
console.log('PASS sent document scope, ownership, path, integrity, short reads and cancellation');
