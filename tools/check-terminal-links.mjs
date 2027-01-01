#!/usr/bin/env node
// Run against the packaged implementation with an in-memory terminal owner.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { patchTerminalLinks } from './lib/terminal-links.mjs';
const read = name => readFileSync(new URL('../'+name, import.meta.url),'utf8').replaceAll('\r','');
const {coreVersion} = JSON.parse(read('hostcore/core-recipe.json'));
const entry = 'dist/core/work/dsh-core-'+coreVersion+'/node_modules/@deepseek-ai/dsh-tool-terminal/lib/index.js';
const source = read(entry);
assert.equal(patchTerminalLinks(source),source,'repack the core first');
const {apply} = await import('../'+entry);
const registration = new Map();
const agent = {};
const exec = {agent,signal:new AbortController().signal};
const id = '27e28abc-f012-4777-9c45-0123456789ab';
const sessionId = 'pty-2';
const session = {sessionId,name:'build',type:'shell',status:{kind:'running'},motd:''};
const info = {origin:'agent',state:'running',id};
const ctx = {
  systemPrompt:{section(){},getSectionOrder(){return 1;}},
  tools:{register:tool=>registration.set(tool.name,tool)},
  workingDirectory:{ensure:async()=>'/test'},
  terminals:{
    expectOwned(owner,key){
      assert.equal(owner,agent);
      assert.equal(key,sessionId);
      return {session:{terminal:{info}}};
    },
    async spawn(){return session;},
    list(){return [session];},
    read(){return {text:'hello',totalLines:1,lineBegin:0,lineEnd:1,truncated:false};},
    startSend(){return {done:Promise.resolve({viewport:'sample',waitReason:'inferred_idle',sessionStatus:session.status,truncated:false})};}
  }
};
apply(ctx);
for (const [name,args] of [['terminal_open',{type:'shell'}],['terminal_send',{sessionId,text:'sample'}],
  ['terminal_read',{sessionId}],['terminal_list',{}]]) {
  const tool = registration.get(name);
  const value = await tool.execute(args,exec);
  assert.ok(!JSON.stringify(value).includes(id));
  assert.ok(!JSON.stringify(tool.output.render(args,value)).includes(id));
  const meta = tool.output.presentationMeta(args,value);
  assert.deepEqual(meta.dshmTerminalLinks,[{sessionId,id}]);
  if (name==='terminal_send') assert.equal(meta.viewport,'sample');
  assert.ok(!tool.output.presentationMeta(args,value)?.dshmTerminalLinks,'no stale binding on replay');
}
for (const patch of [{origin:'user'},{id:'pty-2'},{state:'exited'}]) {
  const tool=registration.get('terminal_read'), args={sessionId};
  const prior={...info};
  Object.assign(info,patch);
  const value=await tool.execute(args,exec);
  assert.equal(tool.output.presentationMeta(args,value),null);
  Object.assign(info,prior);
}

const trajectory=read('appstate/src/main/ets/model/Trajectory.ets');
const project=runInNewContext(stripTypeScriptTypes(trajectory.match(/^export function projectTerminalLinks\([\s\S]+?^}/m)[0]
  .replace('export ','')+'\nprojectTerminalLinks'),{getString:(v,k)=>v[k],getField:(v,k)=>v[k],isRecord:v=>!!v&&typeof v==='object'});
const link={sessionId,id};
assert.deepEqual(JSON.parse(JSON.stringify(project({dshmTerminalLinks:[link]}))),[link]);
for(const bad of [undefined,[],[{}],[link,link],[link,{...link,sessionId:'pty-3'}],
  [link,{...link,id:'941192d4-d468-46cc-8c9e-64041ee7e34e'}],[{sessionId:'pty-0',id}],
  [{sessionId,id:'name'}],Array(65).fill(link)]) assert.equal(project({dshmTerminalLinks:bad}),undefined);
const shell=read('phone/src/main/ets/mobile/MobileShell.ets');
const method=(source,name)=>source.match(new RegExp('^  (?:private )?(?:async )?'+name+'\\([\\s\\S]*?^  \\}', 'm'))[0];
const [agentId,focus]=['agentTerminalId','focusAgentTerminal'].map(n=>method(shell,n));
let done;
const Sheet=runInNewContext(stripTypeScriptTypes('class Sheet {\n'+agentId+'\n'+focus+'\n}\nSheet'),{
  getString:(v,k)=>v[k],parseJson:JSON.parse,$r:k=>k,
  AgentTerminalSource:class {hasAgent(){return new Promise(resolve=>done=resolve);}}
});
const calls=[],errors=[];
const item={toolName:'terminal_read',terminalLinks:[link],toolArgs:JSON.stringify({sessionId})};
const panel=Object.assign(new Sheet(),{
  commandEntry:()=>({receipt:[{id:'pty-92',status:'running'},{id:sessionId,status:'running'}]}),
  toolDetailCurrent:ticket=>ticket===panel.toolDetailTicket,toolDetailTicket:3,toolDetailItem:item,
  composerSession:'S',appForegroundActive:true,snap:{},showTerminalAction:()=>true,
  getUIContext:()=>({getPromptAction:()=>({showToast:m=>errors.push(m)})}),
  openSessionTerminal:target=>calls.push(target)
});
assert.equal(panel.agentTerminalId({...item,terminalLinks:undefined},0),'');
assert.equal(panel.agentTerminalId({...item,toolArgs:'{"sessionId":"pty-92"}'},0),'');
const list={...item,toolName:'terminal_list'};
assert.equal(panel.agentTerminalId(list,0),'');
assert.equal(panel.agentTerminalId(list,1),id);
const late=panel.focusAgentTerminal(item,0);
panel.toolDetailTicket++;
done(true);
await late;
assert.deepEqual(calls,[]);
const expired=panel.focusAgentTerminal(item,0);
done(false);
await expired;
assert.equal(errors.length,1);
assert.deepEqual(calls,[]);
const live=panel.focusAgentTerminal(item,0);
done(true);
await live;
assert.deepEqual(calls,[id]);

// The one-shot watch is always released, even on synchronous delivery.
const probe=runInNewContext(stripTypeScriptTypes('class Source {\n'+method(
  read('phone/src/main/ets/mobile/MobileTerminalClient.ets'),'hasAgent')+'\n}\nSource'),{setTimeout,clearTimeout});
for(const synchronous of [false,true]){
  let released=0;
  const candidate=Object.assign(new probe(),{watch(_session,emit){
    if(synchronous)emit([{id}]);
    else queueMicrotask(()=>emit([{id:'other',title:id}]));
    return ()=>released++;
  }});
  assert.equal(await candidate.hasAgent('S',id),synchronous);
  assert.equal(released,1);
}

if(process.argv.includes('--self-test')) {
  assert.throws(()=>patchTerminalLinks(source.replace('name: "terminal_read"','name: "other"')));
  assert.throws(()=>patchTerminalLinks(source.replace('ctx.terminals.expectOwned','ctx.terminals.unknown')));
  assert.throws(()=>patchTerminalLinks(source+'\nfunction apply(ctx, config = {}) {'));
}
console.log('PASS terminal presentation links, identity, projection and replay');
