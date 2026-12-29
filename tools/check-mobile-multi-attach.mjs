#!/usr/bin/env node
// Replay the device picker calls and the UI consumer with synthetic grants and receipts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const pickerSource = read('platform/src/main/ets/system/FilePicker.ets');
const shell = read('phone/src/main/ets/mobile/MobileShell.ets');
function method(name) {
  const body = shell.match(new RegExp('^  private async '+name+'\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(body,name);
  return body[0];
}

async function verify(code) {
  const select = code.match(/^export async function pickAttachments\([\s\S]*?^\}/m)[0].replace('export ','');
  const app = 'class UI {\n'+['collectAttachments','pickHomeStaged','addAttachment'].map(method).join('\n')+'\n}';
  const uris = ['first','empty','denied','large','cancel','last'];
  const closed=[], opened=[], seen=[];
  let active=true, live=0, calls=0, gallery=false;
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
  active=true;
  let owner='A';
  const attached=[],added=[];
  const ui=Object.assign(new api.UI(),{
    active:true,tab:'home',homeInput:{},activeHostId:'',composerHost:'',composerSession:'A',connectGeneration:1,
    snap:{selectedSessionId:'A'},sessionInput:{},hub:{snapshot:()=>({selectedSessionId:owner}),
      attachLocalFile:async(name,_b,_size,type)=>{attached.push([name,type]);return {ok:name!=='cancel'};}},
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
  assert.ok(!ui.attachmentIssues.join('').includes('private path'));
  assert.equal(ui.homeAttachBusy,false);
  ui.detailOpen=true;
  gallery=true;
  await ui.addAttachment(true);
  assert.deepEqual(attached,[['first','image/jpeg'],['cancel','image/jpeg'],['last','image/jpeg']]);
  assert.equal(ui.attachmentIssues.length,4);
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
await verify(pickerSource);
if(process.argv.includes('--self-test')){
  await assert.rejects(verify(pickerSource.replace('options.maxSelectNumber = limit;', 'options.maxSelectNumber = 1;')));
  await assert.rejects(verify(pickerSource.replaceAll('if (!current()) { return; }','')));
}
console.log('PASS ordered file/photo picking, scoped delivery, partial failure and handle release');
