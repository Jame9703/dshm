#!/usr/bin/env node
// Replay the device picker calls and the UI consumer with synthetic grants and receipts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const pickerSource = read('platform/src/main/ets/system/FilePicker.ets');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
const retrySource = read('phone/src/main/ets/mobile/MobileUploadRetry.ets')
  .replace(/^import type .*;$/gm,'').replace('export class','class');
function method(name) {
  const body = shell.match(new RegExp('^  private (?:async )?'+name+'\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(body,name);
  return body[0];
}

async function verify(code) {
  const select = code.match(/^export async function pickAttachments\([\s\S]*?^\}/m)[0].replace('export ','');
  const app = retrySource+'\nclass UI {\n'+['collectAttachments','pickHomeStaged','addAttachment',
    'uploadPickedAttachment','clearUploadReport'].map(method).join('\n')+'\n}';
  const uris = ['first','empty','denied','large','cancel','last'];
  const closed=[], opened=[], seen=[];
  let active=true, live=0, calls=0, gallery=false, snapshotReads=0, snapshotReleases=0;
  class Picker {
    async select(options) {
      calls++;
      assert.equal(options.maxSelectNumber,20);
      return gallery ? {photoUris:uris} : uris;
    }
  }
  const value = (outcome,name) => ({outcome,name,bytes:3,base64:'YWJj',mediaType:'text/plain'});
  const api = runInNewContext(stripTypeScriptTypes(select+'\n'+app+'\n({pickAttachments,UI})'),{
    picker:{DocumentSelectOptions:class {},DocumentViewPicker:Picker},
    photoAccessHelper:{PhotoViewPicker:Picker,PhotoViewMIMETypes:{IMAGE_TYPE:1}},
    fs:{OpenMode:{READ_ONLY:0},async open(uri){
      assert.equal(live,0); opened.push(uri);
      if (uri==='denied') throw Error('private path');
      live++;
      return {fd:uri};
    },async close(f){closed.push(f.fd);live--;}},
    nameOfUri:uri=>uri,outcomeOf:value,
    PickOutcome:{PICKED:'ok',FAILED:'bad',TOO_LARGE:'large',CANCELLED:'cancelled'},
    stageDraftFile:async(fd,name)=>{
      const file=value(fd==='empty'?'bad':fd==='large'?'large':'ok',name);
      if(gallery && fd==='cancel'){
        file.base64='';
        file.snapshot={read:async()=>{snapshotReads++;return Uint8Array.of(97,98,99);},
          release:()=>{snapshotReleases++;}};
      }
      return file;
    },
    util:{Base64Helper:class {async encodeToString(data){return Buffer.from(data).toString('base64');}}},
    readScanAttachment:async(fd,name)=>value(fd==='empty'?'bad':fd==='large'?'large':'ok',name),
    isFolderPickerCancelCode:()=>false, TAB_HOME:'home',
    getContext:()=>({resourceManager:{getStringSync:(_id,a,b)=>a+'/'+b}}),
    localized:(_,id)=>id,$r:id=>({id}),COMPOSER_FOCUS_RESTORE_DELAY_MS:1
  });
  await api.pickAttachments({},false,()=>active,async(file,i)=>{
    assert.equal(live,0);
    seen.push(file.name);
    if(i===2)active=false;
  });
  assert.deepEqual(seen,['first','empty']);
  assert.deepEqual(closed,seen);
  assert.deepEqual(opened,seen,'no further file opens after owner change');
  active=true;
  let owner='A';
  const attached=[],added=[];
  const ui=Object.assign(new api.UI(),{
    active:true,tab:'home',homeInput:{},activeHostId:'',composerHost:'',composerSession:'A',connectGeneration:1,
    snap:{selectedSessionId:'A'},sessionInput:{},hub:{snapshot:()=>({selectedSessionId:owner}),
      mobileAttachmentDraftRevision:()=>attached.length,
      attachLocalFile:async(name,_b,_size,type)=>{
        attached.push([name,type]);
        return name==='cancel' ? {ok:false,retryable:true} : {ok:true,pending:{name,receiptId:'r'+attached.length}};
      }},
    archiveBlockStateFor:()=>0,
    offerDocumentCopy:async f=>f.name!=='cancel', addHomeStaged:f=>added.push(f.name),
    closeSheet(){this.sheet='';},showSheet(name){this.sheet=name;},
    syncPendingSheet(){},scheduleComposerFocusRestore(){},noteSessionDraftAttachmentAdded(){}
  });
  await ui.pickHomeStaged('file');
  assert.deepEqual(added,['first','last']);
  assert.equal(ui.sheet,'attachmentReport');
  assert.equal(ui.attachmentAdded,2);
  assert.equal(ui.attachmentIssues.length,4);
  assert.ok(!JSON.stringify(ui.attachmentIssues).includes('private path'));
  assert.equal(ui.homeAttachBusy,false);
  ui.detailOpen=true;
  gallery=true;
  await ui.addAttachment(true);
  assert.deepEqual(attached,[['first','image/jpeg'],['cancel','image/jpeg'],['last','image/jpeg']]);
  assert.equal(ui.attachmentIssues.length,4);
  assert.equal(snapshotReads,1,'the local session must also stage large files without retaining base64');
  assert.equal(snapshotReleases,0,'keep a retryable selection while the report is open');
  assert.equal(ui.uploadRevision,3);
  assert.deepEqual([...ui.issueIndices],[2,3,4,5]);
  assert.deepEqual([...ui.retryableIndices],[5]);
  assert.equal(ui.uploadRetry.has(5),true,'only a failed upload retains the picker selection');
  for(const i of [1,2,3,4,6]) assert.equal(ui.uploadRetry.has(i),false);
  const report=ui.uploadRetry;
  ui.clearUploadReport();
  assert.equal(report.has(5),false);
  assert.equal(snapshotReleases,1,'close the unclaimed snapshot exactly once');
  ui.hub.attachLocalFile=async name=>{owner='B';attached.push([name]);return {ok:true};};
  await ui.addAttachment(true);
  assert.equal(attached.length,4);
  assert.equal(ui.attachBusy,false);
  assert.equal(ui.systemPickerActive,false);
  assert.equal(calls,4);
  owner='A';
  gallery=false;
  uris.splice(0,uris.length,'valid1','valid2');
  const toasts=[];
  ui.getUIContext=()=>({getPromptAction:()=>({showToast:line=>toasts.push(line)})});
  ui.detailOpen=false;
  ui.sheet='';
  await ui.pickHomeStaged('file');
  assert.equal(ui.notice,'');
  assert.equal(ui.sheet,'');
  assert.equal(toasts.length,1);
  assert.deepEqual(added.slice(-2),uris);
  assert.equal(live,0);
}
// Exercise the production staging code with isolated private descriptors and a short last chunk.
async function verifySnapshot(code) {
  const impl=code.match(/^class PickedSnapshot \{[\s\S]*?^\}/m)[0]+'\n'+
    code.match(/^async function stageDraftFile\([\s\S]*?^\}/m)[0];
  let unlinked=false, reads=0, closes=0, sourceOffset=0, targetOffset=0;
  const input=Buffer.alloc(524289);
  for(let i=0;i<input.length;i++)input[i]=i%251;
  const target=Buffer.alloc(input.length);
  const stage=runInNewContext(stripTypeScriptTypes(impl)+'\nstageDraftFile',{
    PickOutcome:{PICKED:'ok',FAILED:'bad'},MAX_ATTACHMENT_BYTES:16777216,
    outcomeOf:outcome=>({outcome}),mediaTypeOf:()=>'',util:{generateRandomUUID:()=> 'id'},
    fs:{
      OpenMode:{READ_WRITE:2,CREATE:64,NOFOLLOW:262144},
      statSync:fd=>({size:fd===1?input.length:targetOffset}),
      unlinkSync:path=>{assert.equal(path,'/cache/draft-id');unlinked=true;},
      lseek:(fd,n)=>{assert.equal(fd,2);return targetOffset=n;},
      async read(fd,buf,opts){
        reads++;
        const offset=fd===1?sourceOffset:targetOffset;
        const size=opts?.length??buf.byteLength;
        new Uint8Array(buf).set((fd===1?input:target).subarray(offset,offset+size));
        if(fd===1)sourceOffset+=size;
        else targetOffset+=size;
        return size;
      },
      async write(fd,buf,opts){
        assert.equal(unlinked,true,'unlink before writing any data');
        assert.equal(fd,2);
        target.set(new Uint8Array(buf,0,opts.length),targetOffset);
        targetOffset+=opts.length;
        return opts.length;
      }
    },
    fileIO:{
      openSync:(path,flags,mode)=>{assert.equal(mode,384);assert.equal(flags,262338);return 2;},
      fstatSync:()=>({nlink:unlinked?0:1}),closeSync:()=>{closes++;}
    }
  });
  const file=await stage(1,'fixture','/cache',()=>true);
  assert.equal(file.outcome,'ok');
  assert.equal(file.base64,'');
  assert.equal(reads,3);
  assert.deepEqual(target,input);
  const expected=Buffer.from(input);
  input.fill(0);
  assert.deepEqual(Buffer.from(await file.snapshot.read()),expected);
  assert.deepEqual(Buffer.from(await file.snapshot.read()),expected);
  const pending=file.snapshot.read();
  file.snapshot.release();
  assert.equal(closes,0);
  assert.equal(await pending,undefined);
  file.snapshot.release();
  assert.equal(closes,1);
  assert.equal(await file.snapshot.read(),undefined);
  assert.equal((await stage(1,'another','/cache',()=>false)).outcome,'bad');
  assert.equal(closes,2);
}
await verifySnapshot(pickerSource);
await verify(pickerSource);
if(process.argv.includes('--self-test')){
  await assert.rejects(verifySnapshot(pickerSource.replace('fs.unlinkSync(path);','')),assert.AssertionError);
  await assert.rejects(verify(pickerSource.replace('options.maxSelectNumber = limit;', 'options.maxSelectNumber = 1;')));
  await assert.rejects(verify(pickerSource.replaceAll('if (!current()) { return; }','')));
}
console.log('PASS ordered file/photo picking, scoped delivery, partial failure and handle release');
