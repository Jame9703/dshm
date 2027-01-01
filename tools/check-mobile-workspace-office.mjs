#!/usr/bin/env node
/** Exercise the production preview → editor transition with no access to real user files. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import {setImmediate as tick} from 'node:timers/promises';

const read = path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const mobile = name=>read('phone/src/main/ets/mobile/Mobile'+name+'.ets');
const store = name=>read('appstate/src/main/ets/store/'+name+'.ets');
function methods(source,names){
  return names.map(name=>{
    const code=source.match(new RegExp('^  (?:private )?(?:async )?'+name+'\\([\\s\\S]*?^  \\}','m'))?.[0];
    assert.ok(code,name);return code;
  }).join('\n');
}
const shell=mobile('Shell');
assert.match(shell,/canEditOffice: this.workspaceOfficeReady\(this.snap.filePreview\),\s+onEditOffice: this.workspaceOfficeAction\(this.snap.filePreview\)/);
const source=[
  mobile('FileLink').replace(/^import .*$/gm,'').replaceAll('export ',''),
  'class Browser {',methods(store('WorkspaceFiles'),['officePath']),'}',
  'class Hub {',methods(store('SessionHub'),['workspaceOfficePath']),'}',
  'class Reader {',methods(mobile('Workspace'),['officeCopyName','canEditOfficeCopy','requestEditOfficeCopy']),'}',
  'class Shell {',methods(shell,['workspaceOfficeReady','workspaceOfficeAction','bindOfficeView','backToOfficePreview']),'}',
  '({Browser,Hub,Reader,Shell})'
].join('\n');
function fixture(api){
  const page={name:'预算.xlsx',path:'data/预算.xlsx',kind:'binary',size:159,note:''};
  const identity={absolutePath:'/work/'+page.path,version:'initial',bytes:page.size};
  const snap={connected:true,filePreview:page};
  const log={stats:0,opens:[],reads:[],saves:[],toasts:0};
  const browser=Object.assign(new api.Browser(),{preview:page,previewRead:1,root:'/work',scope:'A',
    previewVersion:'initial',valid:()=>true,listed:()=>true,async stat(path){log.stats++;assert.equal(path,page.path);return identity;}});
  const hub=Object.assign(new api.Hub(),{fileBrowser:browser,hostRevision:8,selectedSessionId:'A',unaryReady:true,
    mobileAttachmentScoped:true,archiveBlocksSend:()=>false,terminalHostRevision:()=>hub.hostRevision,
    snapshot:()=>snap,async readOfficeReveal(...args){log.reads.push(args);return {ok:true};},
    async saveOfficeCopy(...args){log.saves.push(args);return '/work/data/预算 (edited).xlsx';}});
  const ui=Object.assign(new api.Shell(),{sheet:'files',featureSheetVisible:true,appForegroundActive:true,snap,hub,
    messageWorkspace:'/work',filesOwner:'local:A',filesGeneration:5,composerSession:'A',composerKey:'local:A',connectGeneration:5,
    messageSessionCurrent:(owner,gen)=>owner===ui.composerKey&&gen===ui.connectGeneration,archiveSendBlocked:()=>false,
    showSheet(name){log.opens.push(name);ui.sheet=name;},
    getUIContext:()=>({getPromptAction:()=>({showToast(){log.toasts++;}})})});
  const reader=Object.assign(new api.Reader(),{canEditOffice:true,page,onEditOffice:ui.workspaceOfficeAction(page)});
  return {ui,hub,browser,snap,page,identity,log,reader,click:()=>reader.requestEditOfficeCopy(page.path)};
}
async function verify(code){
  const api=runInNewContext(stripTypeScriptTypes(code),{PreviewKind:{BINARY:'binary'},$r:id=>id});
  for(const extension of ['xlsx','docx','pptx']){
    const f=fixture(api);f.page.name='sample.'+extension;f.page.path='data/'+f.page.name;f.identity.absolutePath='/work/'+f.page.path;
    f.click();f.click();await tick();
    assert.deepEqual(f.log.opens,['officeReveal']);
    assert.equal(f.log.stats,1);
    const view=f.ui.officeView;
    assert.equal(view.target.path,f.identity.absolutePath);
    assert.equal((await view.read('',0,'')).ok,true);
    assert.equal(f.log.reads[0][2],f.identity.absolutePath);
    assert.equal(f.log.saves.length,0);
    f.identity.version='changed';
    assert.equal(await view.read('',1,''),undefined);
    const opened=[];
    let guard;
    f.ui.openFilesSheet=(link,current)=>{ f.ui.sheet='files'; guard=current; opened.push(link.path); };
    f.ui.flushSnapshotNow=()=>{ f.snap.filePreview=undefined; };
    view.protect(true,false);
    assert.equal(view.reloadPreview(),false);
    view.protect(false,true);
    assert.equal(view.reloadPreview(),false);
    view.protect(false,false);
    assert.equal(view.reloadPreview(),true);
    assert.deepEqual(opened,[f.page.path]);
    assert.equal(f.snap.filePreview,undefined);
    assert.equal(guard(),true);
    f.hub.hostRevision++;
    assert.equal(guard(),false);
    f.hub.hostRevision--;
    assert.equal(view.reloadPreview(),false);
    assert.equal(opened.length,1);
    assert.equal(f.ui.sheet,'files');
    assert.equal(view.current(),false);
    assert.equal(await view.read('',2,''),undefined);
  }
  for(const change of [
    f=>f.reader.sent=true,f=>f.reader.loading=true,f=>f.page.name='a.xls',f=>f.page.note='error',
    f=>f.page.size=0,f=>f.page.kind='text',f=>f.ui.activeHostId='remote',f=>f.ui.sheet='other',
    f=>f.ui.pendingSheetVisible=true,f=>f.hub.mobileHostId='remote',f=>f.hub.selectedSessionId='B',
    f=>f.browser.scope='B',f=>f.browser.valid=()=>false,f=>f.browser.listed=()=>false,
    f=>f.identity.version='changed',f=>f.identity.bytes++,f=>f.identity.absolutePath='/outside/'+f.page.path]){
    const f=fixture(api);change(f);f.click();await tick();assert.deepEqual(f.log.opens,[],String(change));
  }
  for(const change of [f=>{f.ui.filesOwner='local:B';f.ui.composerKey='local:B';},f=>f.ui.connectGeneration++,f=>f.hub.hostRevision++,
      f=>f.snap.filePreview={...f.page},f=>f.browser.previewRead++,f=>f.hub.fileBrowser={...f.browser},
      f=>f.ui.messageWorkspace='/else',f=>f.ui.sheetDismissing=true]){
    const f=fixture(api);f.click();change(f);await tick();assert.deepEqual(f.log.opens,[],String(change));
  }
  const f=fixture(api);f.reader.requestEditOfficeCopy('other.xlsx');await tick();assert.equal(f.log.stats,0);
  f.click();await tick();const v=f.ui.officeView;
  assert.equal(await v.save('version',[]),'');
  v.protect(true,true);
  assert.ok((await v.save('version',[])).endsWith('.xlsx'));
  assert.equal(await v.save('version',[]),'');assert.equal(f.log.saves.length,1);
}
await verify(source);
if(process.argv.includes('--self-test')){
  for(const key of ['this.officeDirty || this.officeSaving || ', '!this.sent && ','!this.loading && ','!this.activeHostId &&','!this.pendingSheetVisible &&',
    'identity.version !== this.previewVersion ||','identity.bytes !== page.size ||','serial === this.previewRead &&',
    'this.filesOwner === owner &&','this.officeOpening === page','savedPath || !current()']){
    const mutant=source.replace(key,key==='this.officeOpening === page'?'false':key.startsWith('savedPath')?'!current()':'');
    assert.notEqual(mutant,source);await assert.rejects(verify(mutant),assert.AssertionError,key);
  }
}
console.log('PASS 工作区 Office 入口、预览身份、只读保护、跨会话与迟到回执');
