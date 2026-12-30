#!/usr/bin/env node
/** 内存回放 .52 grep/glob/read 结果，不读取工作区样本、不访问设备或 Host。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const mobile = name => read('phone/src/main/ets/mobile/' + name + '.ets');
const source = mobile('MobileFileResult');
const dependencies = [read('connection/src/main/ets/protocol/JsonValue.ets'),
  mobile('MobileFileLink'), mobile('MobileSecretDisplay')];
const root = '/qa/workspace';
const path = 'QAF1120/blue/notes.txt';
const absolute = root + '/' + path;
const item = (toolName,args,fileResultMeta,toolOutput='raw result') => ({
  id:'ev-call-qa', callId:'qa', kind:'tool', cardCall:true, toolState:'success', toolName,
  toolArgs:JSON.stringify(args), toolCallTurn:3, toolSuccessTurn:3, fileResultMeta, toolSingleText:true, toolOutput
});
const grep = (patch={}) => item('grep',{pattern:'word',path:root+'/QAF1120',include:'*.{txt,ts}'},
  {shape:'matches',files:[{path,matches:[{lineNumber:2,line:'word'}]}],total:1,truncated:false,...patch});
const glob = (paths=[path]) => item('glob',{pattern:'**/*',path:root+'/QAF1120'},
  {shape:'paths',paths,total:paths.length,truncated:false});
const envelope = path => '<path>'+path+'</path>\n<type>file</type>\n<content>\n13: word\n\n' +
  '(Showing lines 13-24 of 40. Use offset=25 to continue.)\n</content>';
const windowItem = (patch={}) => item('read',{file_path:path,offset:13,limit:12},
  {path:absolute,offset:13,totalLines:40,lang:'text',
    lines:Array.from({length:12},(_,i)=>({number:13+i,text:i===2?'':'row '+i})),...patch},envelope(absolute));
const file = (name,n) => ({path:name,matches:Array.from({length:n},(_,i)=>({lineNumber:i+1,line:'hit'+i}))});
const plain = x => JSON.parse(JSON.stringify(x));

function verify(model) {
  assert.doesNotMatch(model,/fetch\(|@kit\.|@ohos|openFile\(|decodeURIComponent|fileIo|sendPrompt|copyMobileText/);
  const code = [...dependencies,model,'({mobileFileResult,fileResultRows,maskedDisplay})']
    .join('\n').replace(/^import .*;$/gm,'').replaceAll('export ','');
  const api = runInNewContext(stripTypeScriptTypes(code),{
    ToolState:{SUCCESS:'success'}, TrajectoryKind:{TOOL:'tool'}
  });
  const result = (entry,workspace=root)=>api.mobileFileResult(entry,workspace);
  const rows = (view,open=false,collapsed=[])=>api.fileResultRows(view,open,collapsed);
  for (const entry of [grep(),glob(),windowItem()]) {
    const original=JSON.stringify(entry);
    const first=result(entry);
    assert.ok(first);
    assert.equal(result(entry),first,'同一条目不反复解析');
    assert.equal(JSON.stringify(entry),original);
    for(const change of [
      {id:'ev-call-other'},{callId:'other'},{cardCall:false},{toolDiffStatus:'nested'},{toolState:'running'},
      {kind:'message'},{streaming:true},{toolState:'failed'},{toolCallTurn:4},{toolSuccessTurn:undefined},
      {toolCallTurn:-1,toolSuccessTurn:-1},{toolName:'write'},{toolArgs:'{broken'}, {fileResultMeta:{}}
    ]) {
      const key=Object.keys(change)[0];
      assert.equal(result({...entry,...change}),undefined,key);
    }
    for(const workspace of ['','/','//server/share','/root/../tmp']) assert.equal(result(entry,workspace),undefined);
  }

  const single=result(grep());
  assert.equal(single.copy,path+'\n2: word');
  assert.deepEqual(plain(single.rows[1].target),{path,line:2});
  assert.equal(single.files,1);
  assert.equal(single.shown,1);
  const multi=result(grep({files:[file('a.txt',3),file('b.txt',8)],truncated:true,total:450}));
  assert.deepEqual([multi.files,multi.shown,multi.total,multi.truncated],[2,11,450,true]);
  assert.ok(multi.copy.includes('3: hit2\n\nb.txt\n1: hit0'));
  assert.equal(rows(multi).hidden,5);
  assert.equal(rows(multi).gapIndex,4);
  assert.equal(rows(multi).rows.length,8);
  assert.equal(rows(multi).rows[4].text,'b.txt','跨组折叠保留尾部文件头');
  assert.equal(rows(multi).rows.at(-1).line,8);
  assert.equal(rows(multi,true).hidden,5);
  assert.equal(rows(multi,true).gapIndex,-1);
  assert.equal(rows(multi,true).rows.length,13);
  assert.equal(rows(multi,false,[1]).rows.length,5);
  assert.equal(rows(multi,false,[1]).hidden,0);
  assert.deepEqual(Array.from(rows(multi,false,[0,1]).rows,x=>x.text),['a.txt','b.txt']);
  assert.equal(rows(result(grep({files:[file(path,10)],total:10}))).rows[4].line,7,
    '单组不能重复文件头');
  const paths = result(glob([absolute,'./other.txt']));
  assert.equal(paths.copy,path+'\nother.txt');
  assert.deepEqual(plain(paths.rows[0].target),{path,line:0});
  assert.equal(result(glob([])).shown,0);
  assert.equal(result(grep({files:[],total:0})).copy,'');
  const capped=glob([path]);
  capped.fileResultMeta.total=10;
  capped.fileResultMeta.truncated=true;
  assert.equal(result(capped).truncated,true);
  const window=windowItem();
  const readCard=result(window);
  assert.equal(readCard.label,path);
  assert.equal(readCard.lang,'text');
  assert.equal(readCard.copy,window.fileResultMeta.lines.map(item=>item.text).join('\n'));
  assert.deepEqual(Array.from(rows(readCard).rows,x=>x.line),[13,14,15,16,21,22,23,24]);
  assert.deepEqual(plain(readCard.rows[11].target),{path,line:24});
  assert.equal(readCard.truncated,true);
  assert.equal(readCard.total,40);
  assert.equal(readCard.shown,12);
  assert.equal(rows(readCard).hidden,4);
  const blank=item('read',{file_path:path},{path,offset:1,lines:[],totalLines:0},
    '<path>'+absolute+'</path>\n<type>file</type>\n<content>\n(End of file - total 0 lines)\n</content>');
  assert.equal(result(blank).copy,'');
  assert.equal(result(blank).truncated,false);
  const old=window.toolOutput;
  window.toolSingleText=false;
  assert.equal(result(window),undefined);
  window.toolSingleText=true;
  window.toolOutput=envelope(root+'/other.txt');
  assert.equal(result(window),undefined);
  window.toolOutput=old;
  window.toolArgs=JSON.stringify({file_path:'wrong.txt',offset:13});
  assert.equal(result(window),undefined);
  window.toolArgs=JSON.stringify({file_path:path,offset:13,limit:12});
  assert.equal(result(window).copy,readCard.copy);
  window.fileResultMeta={...window.fileResultMeta,lines:[{number:13,text:'new'}]};
  assert.equal(result(window).copy,'new');
  assert.equal(result(window,'/qa/other'),undefined);
  for(const target of ['../escape','a/../b','/qa/workspace-other/a','file:///qa/workspace/a',
    'x%2fy','x%252fy','%2e%2e/z','a\nb','~','~/b','foo\\bar','',null,7]) {
    assert.equal(result(glob([target])),undefined,String(target));
    assert.equal(result(grep({files:[file(target,1)]})),undefined);
    assert.equal(result(windowItem({path:target})),undefined);
  }
  const win=item('glob',{pattern:'*'},{shape:'paths',paths:['C:\\qa\\中文.ts'],total:1,truncated:false});
  assert.equal(result(win,'C:\\qa').copy,'中文.ts');
  for(const patch of [{truncated:0},{total:-1},{total:2},{shape:'paths'},{files:[null]},
    {files:[{path,matches:[]}]},{files:[{path,matches:[{lineNumber:0,line:''}]}]},
    {files:[{path,matches:[{lineNumber:2,line:42}]}]}]) assert.equal(result(grep(patch)),undefined);
  for(const include of ['!bad','x,y',' ',42]) {
    assert.equal(result({...grep(),toolArgs:JSON.stringify({pattern:'q',include})}),undefined);
  }
  for(const patch of [{offset:12},{lines:[{number:12,text:'a'}]},{lang:5},{lines:[{number:41,text:'too far'}]},
    {lines:[{number:13,text:'a'},{number:13,text:'b'}]},{lines:[{number:13,text:'a\nb'}]}]) {
    assert.equal(result(windowItem(patch)),undefined);
  }
  for(const output of ['',envelope(absolute)+'\nmore',envelope(absolute).replace('>file<','>folder<')]) {
    assert.equal(result({...windowItem(),toolOutput:output}),undefined);
  }
  for(const limit of [0,1,1.5,'5']) {
    assert.equal(result({...windowItem(),toolArgs:JSON.stringify({file_path:path,offset:13,limit})}),undefined);
  }
  const secret='sk-'+ '1234567890'.repeat(3);
  assert.equal(result(glob([secret+'.txt'])),undefined);
  const protectedRows=['-----BEGIN PRIVATE KEY-----','demo-sensitive-body','-----END PRIVATE KEY-----',secret];
  const secure=result(windowItem({lines:protectedRows.map((text,i)=>({number:13+i,text}))}));
  assert.equal(secure.copy,api.maskedDisplay(protectedRows.join('\n')));
  assert.ok(!JSON.stringify(secure).includes('demo-sensitive-body'));
  assert.ok(!JSON.stringify(secure).includes(secret));
  const masked=result(grep({files:[{path,matches:[{lineNumber:3,line:secret}]}]}));
  assert.ok(!JSON.stringify(masked).includes(secret));
  assert.equal(result(glob(Array(2001).fill('a.txt'))),undefined);
  assert.equal(result(windowItem({lines:[{number:13,text:'x'.repeat(8193)}]})),undefined);
  const oversized=glob(Array(600).fill('a'.repeat(1000)));
  assert.equal(result(oversized),undefined);
}

verify(source);
if (process.argv.includes('--self-test')) {
  for (const [from,to] of [
    ["item.id !== 'ev-call-' + item.callId",'false'],
    ['item.toolCallTurn !== item.toolSuccessTurn','false'],
    ["item.toolDiffStatus === 'nested'",'false'],
    ['item.cardCall !== true','false'],
    ['item.toolSingleText !== true','false'],
    ['item.toolState !== ToolState.SUCCESS','false'],
    ['hit.output === item.toolOutput','true'],
    ['hit.meta === meta','true'],
    ['hit.workspace === workspace','true'],
    ['line <= previous','false'],
    ['!truncated && shown !== total','false'],
    ["maskedDisplay(values.join('\\n'))","values.join('\\n')"],
    ['needsMask(path)','false'],
    ['tail[0] = header;', ''],
    ['entries.length > MAX_ROWS','false'],
    ['text.length > 8192','false'],
    ['budget < 0','false']
  ]) {
    const mutant=source.replaceAll(from,to);
    assert.notEqual(mutant,source);
    assert.throws(()=>verify(mutant),assert.AssertionError,from);
  }
}
console.log('PASS 手机 grep/glob/read 卡片、路径作用域、行号、首尾折叠、缓存失效和脱敏复制');
