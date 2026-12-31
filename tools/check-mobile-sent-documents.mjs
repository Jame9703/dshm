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
  assert.doesNotMatch(storage,/console\.|hilog|workspaceOriginal|fetch\(|writeSync|unlink/);
}
async function verifyActions(page) {
  const selected = [];
  const writes = [];
  const upload = [];
  let invalidate = false;
  const methods = ['openSentDocument','reuseSentDocument','saveDocumentBytes'].map(name=>method(page,name));
  const Panel = runInNewContext(stripTypeScriptTypes('class Actions {\n'+methods.join('\n')+'\n}\nActions'), {
    ArrayBuffer,$r:key=>key,mimeTypeForName:()=> 'application/pdf',
    picker:{DocumentViewPicker:class {
      async save(opts){ selected.push(opts.newFileNames[0]); if(invalidate) ui.sentDocumentTicket++; return ['chosen']; }
    }},
    writeExport:async(uri,data,valid)=>{ if(valid()) writes.push(uri); return true; },
    util:{Base64Helper:class{async encodeToString(bytes){return Buffer.from(bytes).toString('base64');}}}
  });
  const file = {kind:'file',name:'report.pdf',bytes:3};
  const payload = new Uint8Array([1,2,3]);
  const ui = Object.assign(new Panel(),{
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
  await old.save(payload);
  assert.deepEqual(writes,['chosen']);
  invalidate=true;
  await old.save(payload);
  assert.equal(writes.length,1);
  assert.equal(selected.length,2);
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
async function verifyTextPreview(component) {
  const code = [previewTypes, component.slice(component.indexOf('function searchTextPages('), component.indexOf('export interface SentDocument')),
    mobile('TextPages').replace(/^import .*$/gm,'').replace('@Concurrent','').replaceAll('export ',''),
    mobile('TextSearch').replace(/^import .*$/gm,'').replace('@Concurrent','').replaceAll('export ',''),
    'class Reader {', ...['searchDocument','cancelSearch','revealMatch','load','showTextPage','turnPage','aboutToDisappear','action'].map(n=>method(component,n)),
    '}','({Reader,isDocumentAttachment})'].join('\n');
  let delay;
  let canceled = 0;
  class Task {
    static isCanceled() { return false; }
    constructor(fn, ...args) { this.run = () => fn(...args); }
  }
  const {Reader, isDocumentAttachment} = runInNewContext(stripTypeScriptTypes(code), {
    taskpool:{Task,execute:task=>delay ? delay.promise : task.run(),cancel:()=>canceled++},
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
  assert.throws(()=>wiring(shell.replace('this.openSentDocument(file)','')));
  for(const value of ['!this.mobileHostId && ', 'item.humanPrompt === true && ']) {
    await assert.rejects(verify(hub.replaceAll(value,''),storage),assert.AssertionError);
  }
  await assert.rejects(verify(hub,storage.replace('actual === hash','true')),assert.AssertionError);
}
console.log('PASS sent document scope, ownership, path, integrity, short reads and cancellation');
