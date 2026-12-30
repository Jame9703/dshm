#!/usr/bin/env node
/** 只回放手机工作区图片的加载和打开回调，不碰真实文件、网络、相册。 */
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const read=name=>readFileSync(new URL('../phone/src/main/ets/mobile/'+name+'.ets',import.meta.url),'utf8');
const method=(source,name)=>source.match(new RegExp('^  (?:private )?(?:async )?'+name+'\\([\\s\\S]*?^  \\}','m'))[0];
const page=read('MobileShell'), view=read('MobileReplyPicture');
const source=[
  read('MobileFileLink').replace(/^import .*;$/gm,'').replaceAll('export ',''),
  'class Shell {',method(page,'answerPictureLoader'),method(page,'releaseHistoryImage'),'}',
  'class Thumbnail {',...['aboutToAppear','aboutToDisappear','fetchPicture'].map(name=>method(view,name)),'}',
  '({Shell,Thumbnail})'
].join('\n');
function fixture(api){
  const image='data:image/png;base64,YWJj';
  const row={id:'ev-27',speaker:'assistant',kind:'message'};
  const snap={connected:true,trajectory:[row]};
  const log=[],pending=Promise.withResolvers();
  const ui=Object.assign(new api.Shell(),{
    activeHostId:'',appForegroundActive:true,composerKey:'local:one',composerSession:'one',connectGeneration:4,
    messageWorkspace:'/base',snap,historyImageTicket:0,historyImageActionTicket:0,
    hub:{terminalHostRevision:()=>6,snapshot:()=>snap,readMarkdownPicture(...args){log.push(args);return pending.promise;}},
    messageSessionCurrent:(key,gen)=>key===ui.composerKey && gen===ui.connectGeneration,
    showSheet(name){log.push(name);ui.sheet=name;}
  });
  const card=Object.assign(new api.Thumbnail(),{
    picture:{path:'img/a.png'},phase:'idle',uri:'',version:0,load:ui.answerPictureLoader(row.id)
  });
  card.aboutToAppear();
  return {ui,snap,card,image,log,pending};
}
async function check(code) {
  const api=runInNewContext(stripTypeScriptTypes(code),{TrajectoryKind:{MESSAGE:'message'},Speaker:{ASSISTANT:'assistant'}});
  for (const invalid of ['../a.png','https://invalid/a.png','file:///a.png','%2E%2E/a.png']){
    const {card,log}=fixture(api);
    assert.equal(await card.load(invalid),undefined);assert.equal(log.length,0);
  }
  for(const change of [f=>f.ui.composerSession='other',f=>f.ui.activeHostId='remote',
    f=>f.ui.connectGeneration++,f=>f.ui.appForegroundActive=false,f=>f.ui.hub.terminalHostRevision=()=>7,
    f=>f.snap.trajectory=[],f=>f.snap.trajectory[0].streaming=true,f=>f.ui.messageWorkspace='/b']){
    const f=fixture(api);
    const inFlight=f.card.fetchPicture();
    change(f); f.pending.resolve(f.image); await inFlight;
    assert.equal(f.card.uri,'',String(change));
    const g=fixture(api);
    g.pending.resolve(g.image);await g.card.fetchPicture(); change(g);
    g.card.handle.open();
    assert.equal(g.ui.sheet,undefined,String(change));
  }
  {
    const f=fixture(api);
    const loading=f.card.fetchPicture();
    f.card.aboutToDisappear(); f.pending.resolve(f.image);await loading;
    assert.equal(f.card.uri,'');
    assert.equal(f.card.handle,undefined);
  }
  for(const bad of ['','https://invalid/a.png','data:image/svg+xml;base64,xxx']){
    const f=fixture(api); f.pending.resolve(bad);await f.card.fetchPicture();
    assert.equal(f.card.phase,'error');
  }
  const {card,pending,log,ui,image}=fixture(api);
  const request=card.fetchPicture();
  await card.fetchPicture(); pending.resolve(image);await request;
  assert.deepEqual(log,[['one',6,'ev-27','img/a.png']]);
  assert.equal(card.uri,image);assert.equal(ui.sheet,undefined);
  ui.pendingSheetVisible=true;card.handle.open();assert.equal(ui.sheet,undefined);
  ui.pendingSheetVisible=false;card.handle.open();card.handle.open();
  assert.equal(log.length,2);
  assert.equal(ui.sheet,'historyImage');assert.equal(ui.historyPictureName,'a.png');
  assert.equal(ui.historyImageUri,image);assert.equal(ui.historyImageFile,undefined);
  ui.releaseHistoryImage();assert.equal(ui.historyPictureName,'');
}
const md = readFileSync(new URL('../appstate/src/main/ets/model/Markdown.ets',import.meta.url),'utf8');
const kinds=Object.fromEntries([...md.match(/export enum MdBlockKind \{([^}]+)\}/)[1].matchAll(/(\w+) = '([^']+)'/g)].map(m=>[m[1],m[2]]));
const codeFor=key=>read(key).replace(/^import .*;$/gm,'').replaceAll('export ','');
const mdView=read('MarkdownView');
const parseReader = [md.slice(md.indexOf('function span(')).replaceAll('export ',''),codeFor('MobileFileLink'),
  codeFor('MobileMarkdownTable'),codeFor('MobileMarkdownImage'),'class Reader {',
  ...['separateTables','blocksFor','blockKey','sameBlock'].map(name=>method(mdView,name)),'}\nReader'].join('\n');
function verifyReader(raw){
  const Reader=runInNewContext(stripTypeScriptTypes(raw),{MdBlockKind:kinds});
  const view=Object.assign(new Reader(),{blocks:[],blockVersions:[],parsedText:'',textVersion:0,pictureId:'A',
    workspace:'/project',loadPicture:async()=>undefined,streaming:true});
  const source='![Ridge][mtn]\n\n![Sea](QAR1202.png "Blue")\n\n[mtn]: QAR1201.png';
  view.blocksFor(source);
  assert.equal(view.pictures,undefined);
  view.streaming=false;
  assert.equal(view.blocksFor(source).length,2,'两张图片，隐藏已解析的定义行');
  assert.equal(view.pictures.get(0)?.path,'QAR1201.png');
  assert.equal(view.pictures.get(1)?.path,'QAR1202.png');
  const previous=[view.blockKey(0),view.blockKey(1)];
  const renamed=source.replace('Ridge','Peak');
  view.blocksFor(renamed);
  assert.notEqual(view.blockKey(0),previous[0]);
  assert.equal(view.blockKey(1),previous[1]);
  view.pictureId='session-B';
  view.blocksFor(renamed);
  assert.notEqual(view.blockKey(1),previous[1]);
  view.pictureId='';
  view.blocksFor(renamed);
  assert.equal(view.pictures,undefined);
}
verifyReader(parseReader);
await check(source);
if(process.argv.includes('--self-test')){
  for (const key of ['oldPictures?.get(i)?.alt !== this.pictures?.get(i)?.alt ||','scopeChanged && !!this.pictures?.has(i)']) {
    assert.ok(parseReader.includes(key));
    assert.throws(()=>verifyReader(parseReader.replace(key,key.endsWith('||')?'':'false')),assert.AssertionError);
  }
  for (const key of ['this.messageWorkspace === root &&','this.composerSession === session &&','this.appForegroundActive &&',
    'this.pendingSheetVisible ||','this.sheet ||','!this.mounted || this.version !== key ||','!item.streaming']){
    const mutant=source.replace(key,key==='!item.streaming'?'true':'');
    assert.notEqual(mutant,source);
    await assert.rejects(check(mutant),assert.AssertionError,key);
  }
}
console.log('PASS 工作区缩略图与原图同源、换会话、卸载、迟到回包及外部地址拒绝');
