#!/usr/bin/env node
/** 只在内存中回放手机 Office 另存链路。无真实文件、网络、凭据或设备访问。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const protocol = file => read('connection/src/main/ets/protocol/' + file + '.ets');
const store = file => read('appstate/src/main/ets/store/' + file + '.ets');
const sources = { office: protocol('OfficeCopy'), transport: protocol('OfficeRead'),
  connection: protocol('Connection'), hub: store('SessionHub') };
const workspace = store('WorkspaceFiles');
const select = (text, name, method = false) => {
  const signature = method ? '^  (?:private )?(?:async )?' : 'function ';
  const found = text.match(new RegExp(signature + name + '\\([\\s\\S]*?^' + (method ? '  ' : '') + '\\}', 'm'));
  assert.ok(found, name);
  return found[0];
};
const version = 'a'.repeat(64);
const digest = 'c'.repeat(64);
const path = '/work/表格.xlsx';
const copy = '/work/表格 (edited).xlsx';
const origin = 'http://127.0.0.1:8300';
const ok = { ok: true, path: copy, version: digest, download: '/unused' };
const value = { id: 'xlsx:月报:A2', value: '数据 📈' };
const response = (code = 200, data = ok) => ({
  responseCode: code, result: new TextEncoder().encode(JSON.stringify(data)).buffer
});

function compile(src) {
  const code = [
    protocol('JsonValue'), src.transport, src.office,
    ...['normalPath', 'safeRelative', 'workspaceRoot'].map(name => select(workspace, name)),
    'class Connection {', select(src.connection, 'saveOfficeCopy', true), '}',
    'class Hub {', ...['fileRootFor', 'archiveBlocksSend', 'saveOfficeCopy'].map(name => select(src.hub, name, true)), '}',
    '({ Connection, Hub, officeChangeValid })'
  ].join('\n').replace(/^import .*;$/gm, '').replaceAll('export ', '');
  const state = { calls: [], closed: 0, respond: () => response() };
  const http = { RequestMethod: { POST: 'POST' }, HttpDataType: { ARRAY_BUFFER: 1 },
    createHttp() { return {
      async request(route, options) { state.calls.push({route, options}); return state.respond(); },
      destroy() { state.closed++; }
    }; }
  };
  const api = runInNewContext(stripTypeScriptTypes(code), { http, ArrayBuffer, util: {
    TextEncoder: class { encodeInto(s) { return new TextEncoder().encode(s); } },
    TextDecoder: { create: (...args) => ({ decodeToString: bytes => new TextDecoder(...args).decode(bytes) }) }
  }});
  const make = () => {
    const conn = Object.assign(new api.Connection(), {
      address:{authority:'127.0.0.1:8300',origin,baseUrl:origin}, mux:{}, auth:{},
      jar:{headerFor: authority => authority === '127.0.0.1:8300' ? 'local=mock' : ''}
    });
    const hub = Object.assign(new api.Hub(), {
      mobileAttachmentScoped:true, mobileHostId:'', activity:{}, hostRevision:7, unaryReady:true, conn,
      selectedSessionId:'qa', selectedSubagentParentId:'', archivedIds:[], pendingArchiveIds:[],
      sessions:[{id:'qa',cwd:'/previous',origin:'',raw:{projections:{values:{workingDirectory:'/work'}}}}]
    });
    const save = (file = path, changes = [value], hash = version) => hub.saveOfficeCopy('qa',7,file,hash,changes);
    return {hub, conn, save};
  };
  return {make,state,valid:api.officeChangeValid};
}

async function verify(src) {
  const {make,state,valid} = compile(src);
  const {save} = make();
  const rejected = async op => {
    const before=state.calls.length;
    assert.equal(await op(),'');
    assert.equal(state.calls.length,before,'校验失败不得触发写请求');
  };
  assert.equal(await save(path,[{...value, secret:'do not send'}]),copy);
  const {route,options} = state.calls[0];
  assert.equal(route,origin+'/dshm-office/content');
  assert.equal(options.method,'POST');
  assert.equal(options.usingProxy,false);
  assert.equal(options.usingCache,false);
  assert.equal(options.maxRedirects,0);
  assert.equal(options.header.origin,origin);
  assert.equal(options.header.cookie,'local=mock');
  assert.equal(options.header['content-length'],String(options.extraData.byteLength));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(options.extraData)),{action:'edit',path,version,changes:[value]});
  assert.equal(state.closed,1);
  for (const [file,id,saved] of [
    ['/work/a.b.DOCX','docx:p:0','/work/a.b (edited 2).docx'],
    ['/work/d/t.docx','docx:t:0:2:1','/work/d/t (edited 10).docx'],
    ['/work/演示.pptx','pptx:p:256:4:0','/work/演示 (edited).pptx'],
    ['/work/演示.pptx','pptx:t:256:4:1:0','/work/演示 (edited 27).pptx']
  ]) {
    state.respond=()=>response(200,{...ok,path:saved});
    assert.equal(await save(file,[{id,value:'=文字\n第二行'}]),saved);
  }
  state.respond=()=>response();
  for (const label of ['-1','+5','@名称','abc=7','🚀','x'.repeat(8192)]) {
    assert.equal(valid(path,{...value,value:label}),true);
  }
  for (const bad of ['','\t=SUM(A1:A5)',' =1','=x','q\u0000','a\u000c','\ud800','\udfff','x'.repeat(8193)]) {
    await rejected(()=>save(path,[{...value,value:bad}]));
  }
  for (const id of ['','xlsx:月报:A0','docx:p:1','xlsx:表:1','xlsx:\ud800:A1','xlsx:工\n作:A2',
    'xlsx:'+'a'.repeat(294)+':B2']) {
    await rejected(()=>save(path,[{id,value:'7'}]));
  }
  for (const file of ['/other/a.xlsx','/worktree/sub.xlsx','/work/../x.xlsx','/work/./x.xlsx',
    '/work//a.xlsx','/work/a\\b.xlsx','/work/a\nb.xlsx','/work/a.csv','/work/a.xlsx?b.xlsx','/work/.xlsx']) {
    await rejected(()=>save(file));
  }
  await rejected(()=>save(path,[value],version.slice(1)));
  await rejected(()=>save(path,[]));
  await rejected(()=>save(path,[value,value]));
  const rows = (count,text='n')=>Array.from({length:count},(_,i)=>({id:'xlsx:表:C'+(i+1),value:text}));
  assert.equal(await save(path,rows(40)),copy);
  await rejected(()=>save(path,rows(41)));
  await rejected(()=>save(path,rows(6,'汉'.repeat(8192))));
  for (const patch of [
    {mobileHostId:'other'},{selectedSessionId:'active'},{selectedSubagentParentId:'parent'},
    {hostRevision:9},{mobileAttachmentScoped:false},{unaryReady:false},{archivedIds:['qa']},
    {pendingArchiveIds:['qa']},{sessions:[{id:'qa',cwd:'/work',origin:'subagent'}]},
    {sessions:[{id:'qa',cwd:'/'}]},{sessions:[]}
  ]) {
    const f=make();
    Object.assign(f.hub,patch);
    await rejected(f.save);
  }
  for (const change of [
    conn=>{conn.jar.headerFor=()=>'';},conn=>{conn.jar.headerFor=()=>'bad\nheader';},
    conn=>{conn.address.baseUrl+='/remote';},conn=>{conn.address.origin='http://localhost:8300';},
    conn=>{conn.address={authority:'remote:8300',origin:'http://remote:8300',baseUrl:'http://remote:8300'};
      conn.jar.headerFor=()=>'remote=mock';}
  ]) {
    const f=make(); change(f.conn);
    await rejected(f.save);
  }
  for (const [code,expected] of [[403,''],[413,''],[409,':stale'],[408,':unknown'],[302,':unknown'],
    [500,':unknown'],[504,':unknown']]) {
    const before=state.calls.length;
    state.respond=()=>response(code);
    assert.equal(await save(),expected);
    assert.equal(state.calls.length,before+1);
  }
  state.respond=()=>response(200,{ok:false});
  assert.equal(await save(),'');
  for (const patch of [
    {path},{path:'/else/表格 (edited).xlsx'},{path:'/work/不同 (edited).xlsx'},
    {path:'/work/表格 (edited 1).xlsx'},{path:'/work/表格 (edited 02).xlsx'},
    {path:'/work/表格 (edited).docx'},{path:'/work/表格/../表格 (edited).xlsx'},
    {version:''},{version:'x'.repeat(64)},{ok:undefined}
  ]) {
    state.respond=()=>response(200,{...ok,...patch});
    assert.equal(await save(),':unknown');
  }
  for (const respond of [()=>{throw Error('reset');},()=>({responseCode:200,result:'bad'}),
    ()=>({responseCode:200,result:new Uint8Array([255]).buffer}),()=>response(200,{...ok,pad:'x'.repeat(1048576)})]) {
    state.respond=respond;
    const before=state.calls.length;
    assert.equal(await save(),':unknown');
    assert.equal(state.calls.length,before+1,'写请求不得自动重放');
  }
  for (const invalidate of [
    h=>{h.activity={};}, h=>{h.hostRevision++;},h=>{h.mobileHostId='other';},h=>{h.selectedSessionId='B';},
    h=>{h.sessions[0].raw.projections.values.workingDirectory='/other';},h=>{h.archivedIds.push('qa');},
    h=>{h.conn.mux={};},h=>{h.conn.address={...h.conn.address};},h=>{h.conn.jar={};},h=>{h.conn.auth={};}
  ]) {
    const f=make(), waiting=Promise.withResolvers();
    state.respond=()=>waiting.promise;
    const saving=f.save();
    assert.equal(f.hub.officeCopyWriter,f.hub.activity);
    const count=state.calls.length;
    const second=f.save();
    assert.equal(state.calls.length,count,'同一会话不能并发重复保存');
    assert.equal(await second,'');
    invalidate(f.hub);
    waiting.resolve(response());
    assert.equal(await saving,':unknown','拒绝把迟到结果交给新会话');
    assert.equal(f.hub.officeCopyWriter,undefined);
  }
  assert.equal(state.closed,state.calls.length);
}

await verify(sources);
if(process.argv.includes('--self-test')) {
  const changes = [
    ['transport','maxRedirects: 0','maxRedirects: 1'],
    ['transport','body.byteLength > 131072','false'],
    ['transport','usingProxy: false','usingProxy: true'],
    ['office','changes.length > 40','false'],
    ['office','value.length > 8192','false'],
    ['office','ids.has(change.id)','false'],
    ['office',"!value.trimStart().startsWith('=')",'true'],
    ['office','!saved.startsWith(stem)','false'],
    ['office','!saved.endsWith(extension)','false'],
    ['office','reply.status === 409','false'],
    ['office','/^[a-f0-9]{64}$/i.test(digest)','true'],
    ['office','/^[a-f0-9]{64}$/i.test(version)','true'],
    ['office','broken.test(id) || broken.test(value)','false'],
    ['connection','this.mux === mux','true'],
    ['hub','!this.mobileHostId && this.unaryReady','this.unaryReady'],
    ['hub','this.officeCopyWriter === owner || !current()','!current()'],
    ['hub','this.activity === owner && this.hostRevision === host','this.hostRevision === host'],
    ['hub',"!this.archiveBlocksSend(session, '') && root.length > 1",'root.length > 1']
  ];
  for (const [part,from,to] of changes) {
    const mutated=sources[part].replaceAll(from,to);
    assert.notEqual(mutated,sources[part],from);
    await assert.rejects(verify({...sources,[part]:mutated}),assert.AssertionError,from);
  }
}
console.log('PASS Office 同目录另存、版本冲突、公式拦截、写入边界和失效回执');
