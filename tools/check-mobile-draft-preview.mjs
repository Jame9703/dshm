#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const previewTypes = read('appstate/src/main/ets/model/AttachmentPreview.ets').replaceAll('export ', '');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
const viewer = read('phone/src/main/ets/mobile/MobileSentDocument.ets');
const method = (text,name) => text.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'))[0];

async function verify(source, page) {
  const code = [previewTypes,
    source.match(/^function attachmentLeaf\([\s\S]*?^\}/m)[0],
    'class Hub {', ...['removeAttachment','clearAttachments','consumeSubmittedFiles','attachLocalFile','hasPendingDocument','loadPendingDocument','sessionImageContextCurrent'].map(n=>method(source,n)), '}',
    'class Page {', ...['stagedKey','extractOfficeDraft','homeDocumentSupported','openHomeDocument','openPendingDocument','presentDraftDocument'].map(n=>method(page,n)), '}',
    '({Hub,Page})'
  ].join('\n');
  const data = Uint8Array.of(1,2,3);
  const hash = 'd'.repeat(64);
  let calls = 0, reads = 0;
  const {Hub,Page} = runInNewContext(stripTypeScriptTypes(code), {
    MAX_ATTACHMENT_BYTES:16777216, fileUploadPayload:()=>({}),fileUploadEndpoint:()=> 'upload',projectFileUpload:v=>v,
    async readStoredDocument(dir,id,name,size,current) {
      assert.equal(dir,'/test');
      assert.equal(id,hash);
      assert.equal(name,'document.pdf');
      assert.equal(size,3);
      reads++;
      return current() ? data : undefined;
    },
    draftOfficeText:async (bytes,name)=>name.endsWith('.doc') ? 'One' : 'Two',
    TAB_HOME:1,PickOutcome:{PICKED:'picked'},isImageStaged:file=>file.mediaType==='image/png',
    util:{Base64Helper:class {async decode(value){return new Uint8Array(Buffer.from(value,'base64'));}}}
  });
  const api = Object.assign(new Hub(),{
    unaryReady:true,mobileAttachmentScoped:true,selectedSessionId:'A',mobileHostId:'',hostRevision:1,
    activity:{},attachmentList:[],pendingDocumentRefs:new WeakMap(),notify(){},record(){},
    conn:{getConfig:()=>({isLoopback:true}),async call(){
      calls++;
      return {ok:true,value:{receiptId:'abc',file:{name:'document.pdf',bytes:3,attachmentId:'sha256:'+hash}}};
    }}
  });
  const picked = {name:'document.pdf',outcome:'picked',base64:'AQID',bytes:3};
  const other = {...picked, base64:'BAUG'};
  const ui = Object.assign(new Page(),{
    hub:api,active:true,tab:1,detailOpen:false,activeHostId:'',composerHost:'',connectGeneration:1,
    stagedKeys:new WeakMap(),stagedSerial:0,homeInput:{files:[picked,other],text:'first'},sessionInput:{text:'next'},
    sentDocumentTicket:0,showSheet(name){this.sheet=name;},closeSheet(){this.sheet='';},
    messageSessionCurrent(){return this.detailOpen;},archiveSendBlocked(){return false;},dictationActive(){return false;},
    editHomeInput(text){this.homeInput.text=text;},editSessionInput(text){this.sessionInput.text=text;},
    syncEditor(){},getUIContext:()=>({getHostContext:()=>({filesDir:'/test'})})
  });
  const firstDoc={...picked,name:'A.doc'};
  const secondDoc={...picked,name:'B.ppt'};
  ui.homeInput.files.push(firstDoc,secondDoc);
  ui.homeInput.version=1;
  await ui.openHomeDocument(firstDoc,true);
  await ui.openHomeDocument(firstDoc,true);
  await ui.openHomeDocument(secondDoc,true);
  assert.equal(ui.homeInput.text,'first\n【A.doc】\nOne\n【B.ppt】\nTwo');
  assert.equal(ui.homeInput.files.length,4);
  assert.equal(ui.sheet,undefined);
  assert.equal(calls,0);
  ui.homeInput.text='first';
  const obsolete=ui.openHomeDocument(firstDoc,true);
  ui.homeInput.files.splice(2);
  await obsolete;
  assert.equal(ui.homeInput.text,'first');
  ui.homeInput.files.push(firstDoc);
  const edited=ui.openHomeDocument(firstDoc,true);
  ui.homeInput.version++;
  await edited;
  assert.equal(ui.homeInput.text,'first');
  ui.homeInput.files.pop();
  ui.snap={};
  let synced=0;
  ui.syncEditor=()=>synced++;
  const owner=()=>ui.detailOpen;
  ui.detailOpen=true;
  const delayed=ui.extractOfficeDraft('A.doc',3,false,owner,async()=>data);
  await Promise.resolve();
  ui.detailOpen=false;
  await delayed;
  assert.equal(synced,0);
  ui.detailOpen=true;
  ui.snap.subagentReadOnly=true;
  await ui.extractOfficeDraft('A.doc',3,false,owner,async()=>data);
  assert.equal(synced,0);
  ui.snap.subagentReadOnly=false;
  await ui.extractOfficeDraft('A.doc',3,false,owner,async()=>data);
  assert.equal(synced,1);
  assert.equal(ui.sessionInput.text,'next\n【A.doc】\nOne');
  assert.equal(ui.sessionInput.caret,ui.sessionInput.text.length);
  ui.sessionInput={text:'next'};
  ui.detailOpen=false;
  for (const name of ['demo.ets','main.py','Package.swift','config.YAML','Dockerfile','.gitignore']) {
    assert.equal(ui.homeDocumentSupported({...picked,name}),true,name);
  }
  for (const name of ['bad.txt.exe','nested/a.ts','dir\\x.py','other.bin']) {
    assert.equal(ui.homeDocumentSupported({...picked,name}),false,name);
  }
  assert.notEqual(ui.stagedKey(picked),ui.stagedKey(other));
  ui.openHomeDocument(picked);
  const first = ui.sentDocument;
  assert.deepEqual(await first.read(),data);
  const late = first.read();
  ui.homeInput.files.shift();
  assert.equal(await late,undefined);
  assert.equal(first.insert('removed'),false);
  ui.openHomeDocument(other);
  assert.deepEqual(Array.from(await ui.sentDocument.read()),[4,5,6]);
  assert.equal(ui.sentDocument.insert('extracted'),true);
  assert.equal(ui.homeInput.text,'first\nextracted');
  assert.equal(ui.homeInput.files.length,1);
  assert.equal(calls,0);
  const image = {...picked,name:'example.png',mediaType:'image/png'};
  ui.homeInput.files.push(image);
  ui.openHomeDocument(image);
  assert.equal(ui.sentDocument.image,true);
  assert.deepEqual(await ui.sentDocument.read(),data);
  ui.homeInput.files.pop();
  assert.equal(await ui.sentDocument.read(),undefined);
  ui.openHomeDocument(other);
  ui.activeHostId='remote';
  assert.equal(ui.sentDocument.insert('wrong host'),false);
  ui.activeHostId='';
  ui.detailOpen=true;
  const response=await api.attachLocalFile('document.pdf','AQID',3,'application/pdf');
  assert.equal(response.ok,true);
  const file=api.attachmentList[0];
  assert.equal(api.hasPendingDocument(file),true);
  assert.equal(api.hasPendingDocument({...file}),false);
  api.conn.uploadImage=async()=>({ok:true,value:{receiptId:'img',file:{
    name:'image.png',bytes:8,attachmentId:'sha256:'+hash
  }}});
  assert.equal((await api.attachLocalFile('image.png','iVBORw0KGgo=',8,'image/png')).ok,true);
  const picture = api.attachmentList.pop();
  assert.equal(api.pendingDocumentRefs.get(picture).imageObject,true);
  assert.equal(api.hasPendingDocument(picture),false);
  assert.ok(!JSON.stringify(picture).includes(hash));
  assert.ok(!JSON.stringify(file).includes(hash));
  ui.openPendingDocument(file);
  const doc=ui.sentDocument;
  assert.deepEqual(await doc.read(),data);
  assert.equal(doc.insert('value'),true);
  assert.equal(ui.sessionInput.text,'next\nvalue');
  assert.equal(api.attachmentList[0],file);
  ui.openPendingDocument(file);
  const request=ui.sentDocument.read();
  api.selectedSessionId='other';
  assert.equal(await request,undefined);
  api.selectedSessionId='A';
  api.attachmentList=[];
  assert.equal(ui.sentDocument.insert('removed'),false);
  assert.equal(await ui.sentDocument.read(),undefined);
  assert.equal(reads,2);
  assert.equal(calls,1);
  api.attachmentList=[file];
  api.mobileHostId='remote';
  assert.equal(api.hasPendingDocument(file),false);
  api.mobileHostId='';
  api.conn.getConfig=()=>({isLoopback:false});
  assert.equal(api.hasPendingDocument(file),false);

  // No Host-provided id or URI is ever used to open a phone file on a remote session.
  api.mobileHostId=ui.activeHostId=ui.composerHost='host-A';
  api.attachmentList=[];
  let serial=0, released=0, remoteReads=0;
  api.conn.call=async()=>({ok:true,value:{receiptId:'r'+(++serial),file:{
    name:'pic.png',bytes:3,attachmentId:'sha256:'+hash
  }}});
  const attach = async snapshot => {
    const original={...image,name:'pic.png',uri:'file://private/test',snapshot};
    const result=await api.attachLocalFile(original.name,original.base64,3,original.mediaType,
      undefined,undefined,undefined,undefined,original);
    assert.equal(result.ok,true);
    return api.attachmentList.at(-1);
  };
  const promoted=await attach(undefined);
  assert.equal(api.hasPendingDocument(promoted),true);
  assert.equal(api.hasPendingDocument({...promoted}),false);
  assert.ok(!JSON.stringify(promoted).includes('private'));
  assert.ok(!JSON.stringify(promoted).includes('AQID'));
  ui.openPendingDocument(promoted);
  assert.equal(ui.sentDocument.image,true);
  assert.deepEqual(Array.from(await ui.sentDocument.read()),[1,2,3]);
  assert.equal(serial,1,'preview must not issue another upload');
  assert.equal(reads,2,'remote hash never used with local storage');
  api.mobileHostId='host-B';
  assert.equal(api.hasPendingDocument(promoted),false);
  api.mobileHostId='host-A';
  api.selectedSessionId='B';
  assert.equal(api.hasPendingDocument(promoted),false);
  api.selectedSessionId='A';
  api.removeAttachment(promoted.receiptId);
  assert.equal(await ui.sentDocument.read(),undefined);
  const snapshot=()=>({read:async()=>{remoteReads++;return data;},release:()=>{released++;}});
  const removed=await attach(snapshot());
  const lateRead=api.loadPendingDocument(removed,'/test');
  api.removeAttachment(removed.receiptId);
  assert.equal(await lateRead,undefined);
  assert.equal(released,1);
  const consumed=await attach(snapshot());
  const remaining=await attach(snapshot());
  api.consumeSubmittedFiles('host-A','A',[consumed]);
  assert.equal(released,2);
  assert.equal(api.hasPendingDocument(consumed),false);
  assert.equal(api.hasPendingDocument(remaining),true);
  assert.deepEqual(await api.loadPendingDocument(remaining,'/test'),data);
  api.clearAttachments();
  assert.equal(released,3);
  assert.equal(api.hasPendingDocument(remaining),false);
  const unknown=await api.attachLocalFile('pic.png','AQID',3,'image/png');
  assert.equal(unknown.ok,true);
  assert.equal(api.hasPendingDocument(api.attachmentList[0]),false);
  assert.equal(reads,2);
  assert.equal(remoteReads,2);
}
assert.ok(shell.includes('this.homeInput.files.indexOf(file)'));
assert.ok(shell.includes('this.openPendingDocument(att);'));
assert.ok(shell.includes('this.openHomeDocument(file);'));
assert.ok(viewer.includes('this.document.draft === true'));
async function checkScan(source) {
  const Scan = runInNewContext(stripTypeScriptTypes('class Scan {\n'+method(source,'finishScan')+'\n} Scan'),
    {COMPOSER_FOCUS_RESTORE_DELAY_MS:0});
  const draft = {text:'AB',caret:1,edit(value){this.text=value;}};
  let caretAtSync = -1;
  const persisted = [];
  const view = Object.assign(new Scan(), {scanRequestId: 4, scanMode:'ocr',scanDraft:draft,scanHome:false,
    syncPendingSheet(){},scanCurrent:id=>id===4,syncEditor(){caretAtSync=draft.caret;},
    mobileDraftStore:{}, persistMobileDraft(value){persisted.push(value.caret);},
    cancelMobileScan(){},scheduleComposerFocusRestore(){}});
  const result={status:'ok',text:'CD😀',failedCount:0,files:[]};
  await view.finishScan(3,result);
  assert.equal(draft.text,'AB');
  await view.finishScan(4,result);
  assert.equal(draft.text,'AB\nCD😀');
  assert.equal(caretAtSync,draft.text.length);
  assert.ok(persisted.length && persisted.every(offset=>offset===draft.text.length));
}
const thumbnail = shell.slice(shell.indexOf('struct MobileAttachmentPreview'), shell.indexOf('struct MobileShell'));
assert.match(thumbnail,/Image\(this.source\)\s*\.width\(90\)\s*\.height\(90\)\s*\.objectFit\(ImageFit.Contain\)/);
await checkScan(shell);
await verify(hub,shell);
if(process.argv.includes('--self-test')) {
  await assert.rejects(checkScan(shell.replace(method(shell,'finishScan'),method(shell,'finishScan')
    .replace('draft.caret = draft.text.length;',''))),assert.AssertionError);
  await assert.rejects(verify(hub,shell.replace('draft.version === version && this.sentDocumentTicket', 'true && this.sentDocumentTicket')),assert.AssertionError);
  await assert.rejects(verify(hub.replace('ref.host === this.mobileHostId', 'true'),shell),assert.AssertionError);
  await assert.rejects(verify(hub.replace('ref.session === this.selectedSessionId', 'true'),shell),assert.AssertionError);
  await assert.rejects(verify(hub,shell.replace('draft.files.includes(file)','true')),assert.AssertionError);
  await assert.rejects(verify(hub.replace('this.attachmentList.includes(file)','true'),shell),assert.AssertionError);
  await assert.rejects(verify(hub,shell.replace('host === this.activeHostId && generation === this.connectGeneration;', 'true;')),assert.AssertionError);
}
console.log('PASS unsent documents, ownership, removal, no duplicate upload and host switches');
