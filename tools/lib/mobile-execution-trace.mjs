import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';

const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
const mobile = name => read('phone/src/main/ets/mobile/' + name + '.ets');
const base = mobile('MobileTraceData');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const method = (body, name) => body.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'))[0];
const page = method(read('appstate/src/main/ets/store/SessionHub.ets'), 'readTracePage');
const ui = mobile('MobileExecutionTrace');
const plain=x=>JSON.parse(JSON.stringify(x));

function project(source) {
  const script = [json, mobile('MobileSecretDisplay'), source, '({ codeStepRows,traceEvent,traceTurns,traceSpeed,TraceWindow,traceBands,traceSpans,traceHit,traceRange,traceSelection,TraceDomain,traceZoom,traceCoordinate,traceWindowPart })'].join('\n')
    .replace(/^import .*$/gm,'').replaceAll('export ','');
  const {codeStepRows,traceEvent,traceTurns,traceSpeed,TraceWindow,traceBands,traceSpans,traceHit,traceRange,traceSelection,TraceDomain,traceZoom,traceCoordinate,traceWindowPart}=runInNewContext(stripTypeScriptTypes(script));
  let seq=0;
  const events=[];
  function send(type,data) {
    const row=traceEvent({seq,time:1000+seq++*25,type,data});
    if(row)events.push(row);
  }
  const text=value=>({type:'text',text:value});
  send('model/selection',{model:'Demo'});
  send('turn/start',{turn:1});
  send('step/start',{turn:1,step:1});
  send('system/message',{message:{content:[text('system-hidden')]}});
  send('user/message',{source:{kind:'runtime-context'},content:[text('hidden-context')]});
  send('user/message',{source:{kind:'user'},content:[text('hello')]});
  send('request/header',{header:{payload:'hidden-header'}});
  send('assistant/message',{turn:1,step:1,message:{content:[{type:'reasoning',text:'hidden-reasoning'},text('answer')]},
    stream:[{type:'reasoning-chunks',time0:1111,texts:['','hidden-thought'],dt:[4]}],
    usage:{inputTokens:3,outputTokens:7,cacheReadTokens:5,reasoningTokens:3}});
  send('tool/call',{turn:1,step:1,callId:'root',name:'run_code',arguments:'hidden-args'});
  const sub={rootCallId:'root',parentCallId:'root',subCallId:'one',name:'read'};
  send('tool/ptc-dispatch-start',sub);
  send('tool/ptc-dispatch-start',{...sub,parentCallId:'one',subCallId:'two',name:'bash'});
  send('tool/ptc-dispatch-start',{...sub,rootCallId:'wrong',parentCallId:'one',subCallId:'bad'});
  send('tool/ptc-dispatch-start',{...sub,parentCallId:'two'});
  send('tool/ptc-dispatch',{...sub,parentCallId:'one',subCallId:'two',name:'bash',isError:true,content:[text('failed')]});
  send('tool/ptc-dispatch',{...sub,isError:false,content:[text('ok')]});
  send('tool/result',{turn:2,step:1,message:{source:{kind:'tool',callId:'root'},content:[text('hidden-cross')]}});
  const token='sk-'+'abc12'.repeat(9);
  send('tool/result',{turn:1,step:1,message:{source:{kind:'tool',callId:'root'},isError:false,content:[text(token)]}});
  send('turn/end',{turn:1,reason:{kind:'completed'}});
  send('turn/start',{turn:2});
  send('turn/end',{turn:2,reason:{kind:'aborted'}});
  const end=events.find(e=>e.type==='tool/result'&&e.turn===1).seq;
  const page=events.filter(e=>e.seq<=end);
  const children=codeStepRows(page,'root',1,end);
  assert.deepEqual(Array.from(children,c=>c.event.call),['one','two']);
  assert.deepEqual(Array.from(children,c=>c.state),['done','error']);
  assert.equal(children[1].result,'failed');
  assert.equal(codeStepRows(page,'other',1,end),undefined);
  assert.equal(codeStepRows(page,'root',2,end),undefined);
  assert.equal(codeStepRows(page,'root',1,end+1),undefined);
  assert.equal(codeStepRows(page.slice(0,-1),'root',1,end),undefined);
  const turns=traceTurns(events);
  const boundary = events.findIndex(e=>e.type==='tool/ptc-dispatch-start');
  const older = events.slice(0,boundary);
  const newer = events.slice(boundary);
  assert.equal(traceTurns(newer).length,1,'do not invent a header for a partial turn');
  for (let cut=1;cut<events.length;cut++) {
    const window=new TraceWindow();
    window.extend(events.slice(cut),true);
    const stable=window.turns.filter(t=>!t.partial);
    window.extend(events.slice(0,cut),false);
    assert.deepEqual(plain(window.turns),plain(turns),'restore split at '+cut);
    assert.ok(stable.every(t=>window.turns.includes(t)),'completed turn objects reused');
  }
  const window=new TraceWindow();
  const edge=events.findIndex(e=>e.type==='assistant/message');
  window.extend(events.slice(edge),true);
  assert.equal(window.turns[1].number,1);
  assert.equal(window.turns[1].partial,true);
  assert.equal(window.turns[1].duration,-1);
  window.extend(events.slice(1,edge),true);
  assert.equal(window.turns[1].partial,false);
  window.extend(events.slice(0,1),false);
  assert.deepEqual(plain(window.turns),plain(turns));
  const large=new TraceWindow();
  const lines=Array.from({length:180},(_,i)=>traceEvent({type:'assistant/message',seq:i+2,
    time:100+i,data:{turn:13,step:i+1,message:{content:[text('row '+i)]}}}));
  for(let i=180;i>0;i-=30) {
    large.extend(lines.slice(i-30,i),true);
    assert.equal(large.turns.length,1);
    assert.equal(large.turns[0].partial,true);
    assert.equal(large.turns[0].lines.length,210-i);
  }
  large.extend([traceEvent({type:'turn/start',seq:1,time:90,data:{turn:13}})],false);
  assert.equal(large.turns[0].partial,false);
  assert.equal(large.turns[0].lines.length,180);
  const longText='X'.repeat(1598)+'🧪'+'Y'.repeat(70000);
  const long=traceEvent({seq:15,type:'user/message',data:{source:{kind:'user'},content:[text(longText)]}});
  assert.equal(long.text,'X'.repeat(1598)+'…');
  const longKey=traceEvent({seq:15,type:'user/message',data:{source:{kind:'user'},content:[text('sk-'+'abc12'.repeat(12)+' '+'Y'.repeat(70000))]}});
  assert.ok(!longKey.text.includes('abc12abc12'));
  large.turns[0].lines.forEach((line,index)=>{line.duration=index+1;});
  large.turns[0].lines[178].state='error';
  const bands=traceBands(large.turns[0]);
  assert.equal(bands.length,60);
  assert.equal(bands.reduce((n,b)=>n+b.count,0),180);
  assert.equal(bands.reduce((n,b)=>n+b.weight,0),16290);
  assert.equal(bands.at(-1).line.state,'error');
  assert.deepEqual(plain(traceTurns(older.concat(newer))),plain(turns),'rejoin a split turn once');
  const startOnly = events.filter(e=>e.call!=='two'||e.type!=='tool/ptc-dispatch');
  const pending = traceTurns(startOnly)[1].lines.at(-1).children[0].children[0];
  assert.equal(pending.state,'interrupted');
  const rejected = events.filter(e=>e.call!=='two'||e.type!=='tool/ptc-dispatch-start');
  const partial = traceTurns(rejected)[1].lines.at(-1).children[0].children[0];
  assert.equal(partial.state,'error');
  assert.equal(partial.duration,-1);
  assert.equal(partial.start,0);
  assert.equal(turns.length,2);
  const t=turns[1];
  assert.equal(t.prompt,'hello');
  assert.equal(t.duration,400);
  assert.equal(t.next,turns[0].seq);
  assert.equal(turns[0].state,'aborted');
  assert.equal(JSON.stringify(turns).includes('hidden-'),false);
  assert.equal(JSON.stringify(turns).includes(token),false);
  const model=t.lines.find(l=>l.model);
  assert.equal(model.model,'Demo');
  assert.equal(model.duration,125);
  assert.equal(model.event.first,1115);
  assert.equal(model.event.output,7);
  assert.equal(traceSpeed(model.event),'116.7');
  assert.equal(traceSpeed({...model.event,first:0}),'');
  assert.equal(traceSpeed({...model.event,first:model.event.at}),'');
  assert.equal(traceSpeed({...model.event,output:-1}),'');
  const root=t.lines.at(-1);
  assert.equal(root.duration,200);
  assert.equal(root.children.length,1);
  assert.equal(root.children[0].children.length,1);
  assert.equal(root.children[0].children[0].result,'failed');
  assert.equal(root.children[0].children[0].depth,2);
  const spans=traceSpans(turns,false);
  assert.equal(spans.length,7);
  assert.equal(spans[0].left,0);
  assert.equal(spans.at(-1).lane,2);
  assert.equal(Math.max(...spans.map(s=>s.right)),1);
  const rx=spans.find(s=>s.line.event.call==='two');
  assert.equal(traceHit(spans,2,(rx.left+rx.right)/2,0).line,rx.line);
  assert.equal(traceHit(spans,1,0.9,0),undefined);
  const fixed=traceSpans(turns,true);
  assert.equal(fixed[0].right,1/7);
  assert.equal(fixed.at(-1).right,1);
  assert.deepEqual([...traceRange(fixed,0.99,0.96)],[fixed.at(-1).line.event.seq]);
  assert.ok(traceRange(spans,0,1).has(root.event.seq));
  assert.equal(traceSelection(spans,new Set([9999])),undefined);
  const selection=traceSelection(spans,new Set([rx.line.event.seq]));
  assert.deepEqual(plain(selection),{left:rx.left,right:rx.right});
  const example=[{lines:[
    {event:{type:'assistant/message'},start:1000,duration:200,children:[]},
    {event:{type:'tool/call',call:'a'},start:1100,duration:100,children:[]},
    {event:{type:'assistant/message'},start:8000,duration:200,children:[]}
  ]}];
  assert.deepEqual(plain(traceSpans(example,false).map(s=>[s.left,s.right])),[[0,0.5],[0.25,0.5],[0.5,1]]);
  const domain=new TraceDomain();
  const real=traceSpans(example,false,true,domain);
  assert.equal(domain.start,1000);
  assert.equal(domain.size,7200);
  assert.equal(real[2].left,7000/7200);
  assert.equal(real[2].right,1);
  const all={left:0,width:1};
  const viewport=traceZoom(all,0.25,0.25,0.5,domain.minWidth);
  assert.equal(viewport.left,0.125);
  assert.equal(traceZoom(viewport,0.5,0.5,0.5,domain.minWidth).left,0.25);
  assert.equal(traceCoordinate(viewport,0.25),0.25);
  assert.equal(traceWindowPart(viewport,0.25),0.25);
  assert.equal(traceZoom(viewport,0.25,0.75,1,domain.minWidth).left,0);
  assert.equal(traceZoom(viewport,0.9,0,1,domain.minWidth).left,0.5);
  assert.equal(traceZoom(all,0.5,0.5,0.0001,domain.minWidth).width,20/7200);
  assert.deepEqual(plain(traceZoom(viewport,0.2,0.1,2,0.001)),all);
  traceSpans(turns,true,false,domain);
  assert.equal(domain.minWidth,4/7);
  return turns;
}

async function checkRead(body) {
  const script=[json,'class Hub {',body,'}','new Hub()'].join('\n').replaceAll('export ','');
  const hub=runInNewContext(stripTypeScriptTypes(script),{
    sessionPageEndpoint:()=>'/page',compactionSummaryEndpoint:()=>'/events',followSessionAddress:id=>id,
    followSubagentAddress:(parent,id,mode)=>[parent,id,mode],argsFor:(_endpoint,req)=>req
  });
  const calls=[];
  let pending;
  Object.assign(hub,{activity:{},unaryReady:true,followEpoch:1,hostRevision:3,selectedSessionId:'s',
    conn:{call:async (name,args)=>{calls.push([name,args]);return pending;}}});
  const seen=[];
  const load=(cut=-1,before=-1)=>hub.readTracePage('s',3,cut,before,e=>seen.push(e.seq));
  const result=(seqs,cursor=15)=>({ok:true,value:{cursor,hasMore:true,records:seqs.map(seq=>({type:'event',event:{seq,type:'turn/start'}}))}});
  pending=result([8,11,15]);
  assert.deepEqual(plain(await load()),{through:15,before:8,more:true});
  assert.deepEqual(seen,[8,11,15]);
  pending=result([4,5]);
  await load(15,8);
  assert.deepEqual(plain(calls[0]),['/events',{address:'s',turnWindow:{minMessages:15,minTurns:2},maxMessages:30}]);
  assert.deepEqual(plain(calls[1]),['/page',{address:'s',turnWindow:{minMessages:15,minTurns:2},maxMessages:30,throughSeq:15,beforeSeq:8}]);
  for(const bad of [result([4,5],17),result([4,8]),result([4,4]),result([4,2]),result([0,1])]) {
    pending=bad;
    assert.equal(await load(15,8),undefined);
  }
  const gate=Promise.withResolvers();
  pending=gate.promise;
  const late=load();
  hub.followEpoch++;
  gate.resolve(result([2]));
  assert.equal(await late,undefined);
  assert.deepEqual(seen,[8,11,15,4,5]);
}

async function checkTracePaging(source) {
  const record = (seq,type,data) => ({seq,type,data,time:seq*100});
  const body = [json, mobile('MobileSecretDisplay'),base,'class Panel {',
    ...['reload','collect','matches','rebuild','toggle','resetAxis','refreshedDetail','brush','clearRange','pinch','setView','viewLabel','layoutRange','fitRange','cycleScale','time'].map(n=>method(source,n)),'}','new Panel()'].join('\n')
    .replace(/^import .*$/gm,'').replaceAll('export ','');
  const panel=runInNewContext(stripTypeScriptTypes(body),{TouchType:{Down:0,Move:1,Up:2,Cancel:3},Edge:{Top:0}});
  const reads=[];
  let rows=[];
  let failure=false;
  Object.assign(panel,{actualTime:false,equal:false,view:{left:0,width:1},domain:{size:0},pinchDistance:0,rangeIds:new Set(),drawAxis(){},alive:true,busy:false,revision:0,renderVersion:0,more:false,turns:[],query:'',
    titles:new Map(),title:l=>l.event.type,expanded:new Set(),tree:new Set(),
    source:{setData:next=>{rows=next;}},
    load:async(through,before,accept)=>{
      reads.push([through,before]);
      if(failure)return undefined;
      if(before<0){
        accept(record(31,'assistant/message',{turn:5,step:2,message:{content:[{type:'text',text:'ok'}]}}));
        accept(record(32,'turn/end',{turn:5,reason:{kind:'completed'}}));
        return {through:32,before:31,more:true};
      }
      accept(record(29,'turn/start',{turn:5}));
      accept(record(30,'step/start',{turn:5,step:2}));
      return {through:32,before:29,more:false};
    }});
  await panel.reload(false);
  assert.equal(panel.turns[0].partial,true);
  assert.equal(rows[1].line.duration,-1);
  const first=rows[0];
  panel.rangeActive=true;
  panel.rangeIds.add(31);
  panel.ready=true;
  panel.chart={width:500,height:66};
  panel.detail=rows[1];
  panel.page='traceDetail';
  const firstVersion=panel.renderVersion;
  failure=true;
  await panel.reload(true);
  assert.equal(panel.error,true);
  assert.equal(rows[0],first,'failure preserves the readable window');
  assert.equal(panel.detail,rows[1]);
  failure=false;
  await panel.reload(true);
  assert.equal(panel.error,false);
  assert.equal(panel.renderVersion,firstVersion);
  assert.deepEqual(reads,[[-1,-1],[32,31],[32,31]]);
  assert.equal(rows.length,2);
  assert.equal(rows[0].turn.partial,false);
  assert.equal(rows[1].line.duration,100);
  assert.equal(panel.detail.line,rows[1].line);
  assert.equal(panel.rangeActive,true);
  assert.deepEqual([...panel.rangeIds],[31]);
  assert.equal(panel.rangeWidth,500);
  assert.equal(panel.page,'traceDetail');
  assert.equal(panel.expanded.has(29),true);
  assert.equal(panel.expanded.has(31),false);
  assert.equal(panel.more,false);
  const tap=(type,x,y=30)=>panel.brush({type,touches:[{x,y}],changedTouches:[{x,y}]});
  let detail;
  panel.list={scrollEdge:()=>{}};
  panel.page='';
  panel.showLine=row=>{detail=row;};
  tap(0,310);tap(2,310);
  assert.equal(detail.line.event.seq,31);
  detail=undefined;
  panel.query='no-match';
  tap(0,310);tap(2,310);
  assert.equal(detail,undefined);
  panel.query='';
  tap(0,400);tap(1,180);tap(2,170);
  assert.equal(panel.rangeLeft,170);
  assert.equal(panel.rangeWidth,230);
  assert.equal(panel.rangeActive,true);
  tap(0,181);tap(1,60);tap(3,60);
  assert.equal(panel.rangeLeft,170);
  assert.equal(panel.rangeWidth,230);
  const multi=(type,x,y)=>panel.brush({type,touches:[{x,y:30},{x:y,y:30}],changedTouches:[]});
  tap(0,200);
  multi(0,200,300);
  multi(1,150,350);
  assert.deepEqual(plain(panel.view),{left:0.25,width:0.5});
  assert.ok(Math.abs(panel.rangeLeft-90)<0.00001);
  assert.equal(panel.rangeWidth,410);
  multi(1,100,300);
  assert.ok(Math.abs(panel.view.left-0.3)<0.00001);
  tap(2,100);
  tap(1,130);
  tap(2,130);
  assert.equal(detail,undefined);
  assert.equal(panel.rangeActive,true);
  panel.fitRange();
  assert.ok(panel.view.width>0.46&&panel.view.width<0.53);
  panel.clearRange();
  assert.equal(panel.rangeWidth,0);
  assert.equal(panel.rangeActive,false);
  panel.actualTime=true;
  panel.domain.start=new Date(2027,0,2,1,2,3,219).getTime();
  panel.domain.size=20;
  panel.view={left:0,width:1};
  assert.equal(panel.viewLabel(),'01:02:03.219 – 01:02:03.239');
  panel.domain.size=86400000;
  assert.equal(panel.viewLabel(),'1/2 01:02:03 – 1/3 01:02:03');
  panel.cycleScale();
  assert.equal(panel.actualTime,false);
  assert.equal(panel.equal,false);
  panel.cycleScale();
  assert.equal(panel.equal,true);
  panel.cycleScale();
  assert.equal(panel.actualTime,true);
}

async function checkCodeWindow(source) {
  const code=method(source,'readCodeSteps');
  const script=[json,'class Hub {',code,'}','new Hub()'].join('\n').replaceAll('export ','');
  const calls=[];
  const api=runInNewContext(stripTypeScriptTypes(script),{
    TrajectoryKind:{TOOL:'tool'},sessionPageEndpoint:()=>'/page',
    sessionPagePayload:(id,end,max)=>({id,end,max})
  });
  const item={kind:'tool',toolResultSeq:13,toolCallTurn:1,callId:'p',id:'ev-call-p',toolName:'run_code'};
  const records=['assistant/message','tool/call','tool/ptc-dispatch','tool/result'].map(
    (type,i)=>({type:'event',event:{type,seq:i+10}}));
  let reply={ok:true,value:{records,cursor:13}};
  Object.assign(api,{selectedSessionId:'s',hostRevision:3,unaryReady:true,activity:{},followEpoch:1,
    selectedSubagentParentId:'',trajectoryList:[item],conn:{call:async(name,req)=>{calls.push([name,req]);return reply;}}});
  const ids=[];
  const readOne=(arg=item)=>api.readCodeSteps(arg,'s',3,e=>ids.push(e.seq));
  assert.equal(await readOne({...item}),false);
  assert.equal(calls.length,0);
  assert.equal(await readOne(),true);
  assert.deepEqual(ids,[11,12,13]);
  assert.deepEqual(calls,[['/page',{id:'s',end:13,max:1}]]);
  const pending=Promise.withResolvers();
  reply=pending.promise;
  const late=readOne();
  api.followEpoch++;
  pending.resolve({ok:true,value:{records,cursor:13}});
  assert.equal(await late,false);
  assert.deepEqual(ids,[11,12,13]);
  reply={ok:true,value:{records,cursor:14}};
  assert.equal(await readOne(),false);
  reply={ok:true,value:{records:records.slice(0,2).concat(records.slice(-1)),cursor:13}};
  assert.equal(await readOne(),false);
}

export async function verifyTrace(selfTest) {
  const hubSource=read('appstate/src/main/ets/store/SessionHub.ets');
  await checkCodeWindow(hubSource);
  if(selfTest){
    await assert.rejects(checkCodeWindow(hubSource.replace('this.trajectoryList.includes(item) && item.toolResultSeq','true && item.toolResultSeq')),assert.AssertionError);
    assert.throws(()=>project(base.replace('last.seq !== end','false')),assert.AssertionError);
  }
  await checkTracePaging(ui);
  const turns=project(base);
  const buildMethods=['collect','matches','rebuild','toggle','expandCalls','toggleAll'].map(n=>method(ui,n)).join('\n');
  const controller=runInNewContext(stripTypeScriptTypes('class Panel {\n'+buildMethods+'\n}\nnew Panel()'));
  let visible=[];
  Object.assign(controller,{drawAxis(){},turns,expanded:new Set(),tree:new Set(),renderVersion:0,all:false,query:'',
    title:l=>l.event.name||l.event.type,source:{setData:rows=>{visible=rows;}}});
  controller.rangeActive=true;
  controller.rangeIds=new Set([turns[1].lines.at(-1).event.seq]);
  controller.rebuild();
  assert.equal(visible.length,2);
  controller.query='missing-query';
  controller.rebuild();
  assert.equal(visible.length,0);
  controller.query='';
  controller.rangeActive=false;
  controller.toggleAll();
  assert.ok(controller.all);
  const stableKeys=visible.filter(r=>r.turn.number===1).map(r=>r.key);
  controller.toggle(controller.expanded,turns[0].seq);
  assert.deepEqual(visible.filter(r=>r.turn.number===1).map(r=>r.key),stableKeys);
  assert.equal(controller.renderVersion,0);
  controller.toggle(controller.expanded,turns[0].seq);
  assert.ok(visible.some(r=>r.line?.depth===2));
  controller.toggleAll();
  assert.equal(visible.length,2);
  controller.query='failed';
  controller.rebuild();
  assert.deepEqual(Array.from(visible,r=>r.line?.depth),[undefined,0,1,2]);
  controller.query='hidden-reasoning';
  controller.rebuild();
  assert.equal(visible.length,0);
  const scope=runInNewContext(stripTypeScriptTypes('class Scope {\n'+method(mobile('MobileShell'),'traceSessionCurrent')+'\n}\nnew Scope()'));
  Object.assign(scope,{sheet:'executionTrace',sheetDismissing:false,turnNavigationTicket:42,
    turnPanelOwner:'A',turnPanelGeneration:2,messageSessionCurrent:(key,g)=>key==='A'&&g===2});
  assert.equal(scope.traceSessionCurrent(42,'A',2),true);
  for(const args of [[41,'A',2],[42,'B',2],[42,'A',1]]) assert.equal(scope.traceSessionCurrent(...args),false);
  scope.sheetDismissing=true;
  assert.equal(scope.traceSessionCurrent(42,'A',2),false);
  await checkRead(page);
  const shell=mobile('MobileShell');
  assert.match(method(shell,'applySnapshot'),/this.sheet === 'executionTrace' && \(selectionChanged [\s\S]*?previous\?\.sessionActionHost !== snapshot.sessionActionHost[\s\S]*?this.closeSheet\(\)/);
  assert.ok(ui.includes('LazyForEach(this.source'));
  const chart=ui.slice(ui.indexOf('  Axis() {'),ui.indexOf('  Overview() {'));
  assert.ok(chart.includes('.onTouch((event: TouchEvent): void => { this.brush(event); })'));
  assert.ok(chart.indexOf('.onTouch(')<chart.indexOf('if (this.rangeWidth > 0)'));
  assert.equal(chart.split('.hitTestBehavior(HitTestMode.None)').length-1,4,'selection and its three layers must pass through taps');
  assert.ok(!chart.includes('HitTestMode.Block)'));
  assert.ok(ui.includes('this.rangeActive ? $r(\'app.string.trace_clear_range\')'));
  assert.ok(ui.includes('.systemMaterial(actionButtonMaterial('));
  assert.ok(ui.includes('this.jump(mark, turn.next)'));
  if(selfTest) {
    await assert.rejects(checkTracePaging(ui.replace('this.resetAxis(older)','this.resetAxis(false)')),assert.AssertionError);
    await assert.rejects(checkTracePaging(ui.replace('this.expanded.add(joined.seq)','this.expanded.add(tail.seq)')),assert.AssertionError);
    assert.throws(()=>project(base.replace('if (last?.partial) { this.turns.pop(); }','')),assert.AssertionError);
    assert.throws(()=>project(base.replace('if (!actual) { skipped','if (true) { skipped')),assert.AssertionError);
    assert.throws(()=>project(base.replace('view.left + view.width * from','view.left + from')),assert.AssertionError);
    assert.throws(()=>project(base.replace('maskedDisplay(sample)','sample')),assert.AssertionError);
    assert.throws(()=>project(base.replace('(parent.event.root || parent.event.call) !== event.root','false')),assert.AssertionError);
    await assert.rejects(checkRead(page.replace('this.followEpoch === epoch','true')),assert.AssertionError);
    await assert.rejects(checkRead(page.replace('seq <= last','false')),assert.AssertionError);
  }
}
