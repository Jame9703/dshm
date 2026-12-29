#!/usr/bin/env node
/** 模拟麦克风、授权、系统单引擎租约和听写事件，不访问真实设备。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { setImmediate as turn } from 'node:timers/promises';

const mobile = name => readFileSync(new URL('../phone/src/main/ets/mobile/Mobile' + name + '.ets', import.meta.url), 'utf8');
const source = mobile('MossVoice');
const captureSource = mobile('Dictation').match(/^export class SystemDictationCapture\b[\s\S]*?^}/m)?.[0];
assert.ok(captureSource, '找不到生产采集器');
const Loop = runInNewContext(stripTypeScriptTypes(mobile('MossLoop').replaceAll('export ', '') + '\nMobileMossLoop'),
  { setTimeout:()=>1, clearTimeout(){} });

function systemCapture(raw, stopFails, releaseFails, gate) {
  const calls=[];
  const device={
    on() {}, off() {}, async start() {},
    async stop() {
      calls.push('stop');
      if (stopFails) throw Error('stop');
    },
    async release() {
      calls.push('release');
      if (gate) await gate.promise;
      if (releaseFails) throw Error('release');
    }
  };
  const audio={ AudioSamplingRate:{}, AudioChannel:{}, AudioSampleFormat:{}, AudioEncodingType:{}, SourceType:{},
    createAudioCapturer:async()=>device };
  const Capture=runInNewContext(stripTypeScriptTypes(raw.replace('export ', '') + '\nSystemDictationCapture'), {audio});
  return { capture:new Capture(), calls };
}

async function verifySystemRelease(raw) {
  for (const stopFails of [false,true]) {
    for (const releaseFails of [false,true]) {
      const {capture,calls}=systemCapture(raw,stopFails,releaseFails);
      await capture.start(()=>{});
      if (stopFails && releaseFails) {
        await assert.rejects(capture.release(), '系统 stop 和 release 都失败时不能认定已经停麦');
      } else {
        await assert.doesNotReject(capture.release(), 'stop 或 release 成功即可确认停麦');
      }
      assert.deepEqual(calls,['stop','release']);
    }
  }
}

function fixture(code) {
  const state = {permission:'granted', headset:false, busy:false, starts:0, cancelled:0, released:0,
    failures:0, finishes:0, finished:0};
  const timers = new Map(), frames = [], final = [], preview = [], listeners = [], inputs = [];
  let next = 0;
  class Recognition {
    constructor(mode,events) {
      assert.equal(mode,'short');
      listeners.push(events);
      this.events=events;
    }
    async start() {
      state.starts++;
      if (state.leaseLost) throw Error('occupied');
      state.busy=true;
      if (state.engineGate) await state.engineGate.promise;
    }
    writePcm(chunk) { frames.push(Array.from(chunk)); }
    async finish(ms) {
      state.finishes++;
      assert.equal(ms,2000);
      assert.equal(state.released,state.starts,'先停止采集再结束识别');
      if (state.finishGate) await state.finishGate.promise;
      const result=state.finishResult;
      if (result==='throw') throw Error('finish failed');
      if (result==='final') this.events.onTranscript('','已确认的终稿',true);
      if (result!=='silent') this.events.onState(result==='timeout'?'finish-timeout':'onComplete','');
      // 与 SystemSpeechRecognizer.finish 一致，即使超时也会自行归还租约，并可返回未确认的文本。
      state.finished++;
      state.busy=false;
      return result==='final'?'已确认的终稿':'尚未确认的半句话';
    }
    cancel() { state.cancelled++; state.busy=false; }
  }
  class Env {
    checkMicPermission() { return state.permission; }
    isEngineBusy() { return state.busy; }
    createCapture() {
      if (state.systemCapture) return state.systemCapture;
      return {
        async start(feed) {
          inputs.push(feed);
          if (state.captureGate) await state.captureGate.promise;
          if (state.captureFails) throw Error('capture');
        },
        async release() {
          state.released++;
          if (state.releaseGate) await state.releaseGate.promise;
        }
      };
    }
  }
  const Voice = runInNewContext(code, {
    MOBILE_DICTATION_MAX_MS:60000, MOBILE_DICTATION_CHUNK_BYTES:640,
    MOBILE_DICTATION_PERMISSION_GRANTED:'granted',
    HeadsetVoiceController:{sharedInstance:()=>({isEnabled:()=>state.headset})},
    SystemSpeechRecognizer:Recognition, MobileDictationSystemEnv:Env,
    setTimeout(fn,ms){
      assert.ok(ms===60000 || ms===220);
      const id=++next;
      timers.set(id,()=>{ timers.delete(id); fn(); });
      return id;
    },
    clearTimeout(id){ timers.delete(id); }
  });
  const voice=new Voice();
  const start=()=>voice.start({},text=>final.push(text),()=>state.failures++,text=>preview.push(text));
  return {voice,state,start,frames,listeners,inputs,final,preview,timers};
}

// 真实端点、采集器和循环串联。收到终稿并不意味着允许发送，必须等停麦确认。
async function verifyEndpointRelease(raw) {
  const code=stripTypeScriptTypes(raw.replace(/^import .*$/gm,'').replaceAll('export ','')+'\nMobileMossVoice');
  for (const timing of ['pending','late']) {
    const f=fixture(code);
    const gate=Promise.withResolvers();
    const {capture,calls}=systemCapture(captureSource,true,true,gate);
    f.state.systemCapture=capture;
    const sent=[], reasons=[];
    const loop=new Loop({
      current:()=>true,
      listen:(final,fail)=>f.voice.start({},final,fail,()=>{}),
      stopListening:()=>f.voice.stop(),
      send:async text=>{ sent.push(text); return true; },
      reply:()=>({state:'waiting'}),
      changed:(phase,reason)=>{ if (phase==='idle') reasons.push(reason); }
    });
    assert.equal(loop.start('session','owner'),true);
    await turn();
    assert.equal(loop.currentState(),'listening');
    const events=f.listeners[0];
    events.onTranscript('部分','部分',false);
    events.onState('onEvent','code=3 end');
    [...f.timers.values()].at(-1)();
    await turn();
    assert.deepEqual(calls,['stop','release']);
    if (timing==='pending') events.onTranscript('','停麦尚未确认',true);
    await turn();
    assert.deepEqual(sent,[],'释放未完成不能发送');
    gate.resolve();
    await turn();
    events.onTranscript('','释放失败后的迟到终稿',true);
    await turn();
    assert.deepEqual(sent,[],timing+'：释放失败后不得发送');
    assert.equal(loop.currentState(),'idle');
    assert.ok(reasons.length===1 && ['listen','release'].includes(reasons[0]),'必须报告收音或停麦失败');
    assert.equal(f.state.cancelled,1,'释放失败也必须归还识别租约');
    assert.equal(f.timers.size,0);
  }
}

async function verify(raw) {
  assert.doesNotMatch(raw,/requestPermissionsFromUser|requestMicPermission|ReadAloud|FloatingVoice|startRealtime|console\.|hilog\./);
  const code=stripTypeScriptTypes(raw.replace(/^import .*$/gm,'').replaceAll('export ','')+'\nMobileMossVoice');
  for (const patch of [{permission:'denied'},{permission:'unset'},{headset:true},{busy:true},{leaseLost:true}]) {
    const f=fixture(code);
    Object.assign(f.state,patch);
    assert.equal(await f.start(),false);
    assert.equal(f.state.starts,patch.leaseLost?1:0);
    assert.equal(f.inputs.length,0);
    await f.voice.stop();
    assert.equal(f.state.cancelled,0,'未取得的识别租约不能取消');
  }
  {
    const f=fixture(code);
    const opening=f.start();
    await f.voice.stop();
    assert.equal(await opening,false);
    assert.equal(f.state.starts,0);
  }
  for (const stage of ['engineGate','captureGate']) {
    const f=fixture(code);
    const gate=Promise.withResolvers();
    f.state[stage]=gate;
    const opening=f.start();
    await turn();
    const closing=f.voice.stop();
    assert.equal(await f.start(),false,'资源尚未释放');
    assert.equal(f.state.released,0,'等待启动落定');
    gate.resolve();
    await closing;
    assert.equal(await opening,false);
    assert.equal(f.state.cancelled,1);
    assert.equal(f.state.released,stage==='engineGate'?0:1);
    assert.equal(f.timers.size,0);
  }
  {
    const f=fixture(code);
    f.state.engineGate=Promise.withResolvers();
    const opening=f.start();
    await turn();
    f.state.permission='denied';
    f.state.engineGate.resolve();
    assert.equal(await opening,false);
    assert.equal(f.inputs.length,0);
    assert.equal(f.state.cancelled,1);
  }
  {
    const f=fixture(code);
    f.state.captureFails=true;
    assert.equal(await f.start(),false);
    assert.equal(f.state.cancelled,1);
    assert.equal(f.state.released,1);
  }
  {
    const f=fixture(code);
    assert.equal(await f.start(),true);
    assert.equal(await f.start(),false);
    const input=f.inputs[0], events=f.listeners[0];
    const data=Uint8Array.from({length:1310},(_,i)=>i%251);
    input(data.slice(0,300));
    input(data.slice(300));
    assert.deepEqual(f.frames.map(a=>a.length),[640,640]);
    assert.deepEqual(f.frames.flat(),Array.from(data.slice(0,1280)));
    events.onTranscript('你','你',false);
    events.onTranscript('你好','你好',false);
    assert.deepEqual(f.preview,['你','你好']);
    assert.deepEqual(f.final,[]);
    const oldTimer=[...f.timers.values()][0];
    f.state.releaseGate=Promise.withResolvers();
    events.onTranscript('','你好。',true);
    const closing=f.voice.stop();
    assert.equal(f.voice.stop(),closing);
    input(data);
    events.onTranscript('','重复结果',true);
    events.onState('onError','late');
    assert.deepEqual(f.final,['你好。']);
    assert.equal(f.frames.length,2);
    assert.equal(f.state.failures,0);
    await turn();
    assert.equal(f.state.released,1);
    assert.equal(f.state.cancelled,0,'先释放采集器，再归还识别租约');
    f.state.releaseGate.resolve();
    await closing;
    assert.equal(f.state.cancelled,1);
    assert.equal(f.timers.size,0);
    assert.equal(await f.start(),true);
    oldTimer();
    events.onTranscript('旧','旧',false);
    events.onTranscript('','旧',true);
    assert.deepEqual(f.preview,['你','你好']);
    assert.deepEqual(f.final,['你好。']);
    f.inputs[1](data.slice(0,610));
    assert.equal(f.frames.length,2,'上一句尾部 PCM 不能进入下一句');
    f.listeners[1].onTranscript('','下一句',true);
    assert.deepEqual(f.final,['你好。','下一句']);
    await f.voice.stop();
  }
  for (const result of ['final','silent','timeout','partial','throw']) {
    const f=fixture(code);
    f.state.finishResult=result;
    await f.start();
    const events=f.listeners[0];
    events.onState('onEvent','code=3 noise');
    assert.equal(f.timers.size,1,'尚未听到语音不收尾');
    events.onState('onEvent','code=1 speech');
    events.onTranscript('预览','预览',false);
    events.onState('onEvent','code=3 end');
    events.onState('onEvent','code=3 duplicate');
    assert.equal(f.timers.size,2,'重复终点只能留一个收尾定时器');
    const staleTimer=[...f.timers.values()].at(-1);
    events.onState('onEvent','code=1 resumed');
    assert.equal(f.timers.size,1);
    staleTimer();
    await turn();
    assert.equal(f.state.finishes,0,'继续说话后旧终点不能截断本句');
    f.inputs[0](new Uint8Array(30).fill(8));
    events.onState('onEvent','code=3 end');
    [...f.timers.values()].at(-1)();
    await turn();
    await f.voice.stop();
    assert.equal(f.state.finishes,1);
    assert.equal(f.state.finished,result==='throw'?0:1);
    assert.equal(f.state.cancelled,result==='throw'?1:0,'正常 finish 自行归还租约');
    assert.equal(f.state.released,1);
    assert.equal(f.frames.length,1);
    assert.deepEqual(f.frames[0],[...Array(30).fill(8),...Array(610).fill(0)]);
    assert.deepEqual(f.final,result==='final'?['已确认的终稿']:[],'不使用 finish() 返回的未确认文本');
    assert.equal(f.state.failures,result==='final'?0:1);
    assert.equal(f.timers.size,0);
  }
  for (const stage of ['pending','releasing','finishing','natural']) {
    const f=fixture(code);
    await f.start();
    const events=f.listeners[0];
    f.state.finishResult='final';
    events.onTranscript('部分','部分',false);
    events.onState('onEvent','code=3 end');
    const timer=[...f.timers.values()].at(-1);
    const gate=Promise.withResolvers();
    if (stage==='releasing') f.state.releaseGate=gate;
    if (stage==='finishing') f.state.finishGate=gate;
    if (stage==='natural') events.onTranscript('','系统自行定稿',true);
    if (stage!=='pending') timer();
    await turn();
    const closing=f.voice.stop();
    timer();
    events.onTranscript('','不允许迟到',true);
    if (stage==='finishing' || stage==='releasing') {
      assert.equal(await f.start(),false);
    }
    gate.resolve();
    await closing;
    assert.equal(f.state.released,1);
    assert.equal(f.state.finished,stage==='finishing'?1:0);
    assert.equal(f.state.cancelled,stage==='finishing'?0:1);
    assert.deepEqual(f.final,stage==='natural'?['系统自行定稿']:[]);
    assert.equal(f.state.failures,0);
    assert.equal(f.timers.size,0);
    assert.equal(await f.start(),true);
    events.onState('onEvent','code=3 stale');
    events.onState('onError','late');
    assert.equal(f.timers.size,1);
    assert.equal(f.state.busy,true);
    await f.voice.stop();
  }
  for (const reason of ['onError','onComplete','finish-timeout','timeout','partial','blank']) {
    const f=fixture(code);
    await f.start();
    const listener=f.listeners[0];
    listener.onTranscript('预览','预览',false);
    if (reason==='partial') listener.onTranscript('预览','预览',true);
    else if (reason==='blank') listener.onTranscript('','  ',true);
    else if (reason==='timeout') [...f.timers.values()][0]();
    else listener.onState(reason,'');
    listener.onTranscript('','迟到定稿',true);
    await f.voice.stop();
    assert.equal(f.state.failures,1,reason);
    assert.equal(f.state.released,1);
    assert.equal(f.state.cancelled,1);
    assert.deepEqual(f.final,[]);
    assert.equal(f.timers.size,0);
  }
}
await verify(source);
await verifySystemRelease(captureSource);
await verifyEndpointRelease(source);
if (process.argv.includes('--self-test')) {
  const swallowed=captureSource.replace('if (!stopped) { throw', 'if (false) { throw');
  assert.notEqual(swallowed,captureSource);
  await assert.rejects(verifySystemRelease(swallowed),assert.AssertionError,'检出采集器吞掉停麦失败');
  const ignored=source.replace(/this\.finishing = this\.finishSpeech\(ticket\);\s*this\.finishing\.then/,
    'this.finishing = this.finishSpeech(ticket).then');
  assert.notEqual(ignored,source);
  await assert.rejects(verifyEndpointRelease(ignored),assert.AssertionError,'检出端点收尾错误放行终稿');
  for (const [from,to] of [
    ['env.checkMicPermission() === MOBILE_DICTATION_PERMISSION_GRANTED','true'],
    ['!HeadsetVoiceController.sharedInstance().isEnabled()','true'],
    ['env.isEngineBusy()','false'],
    ['this.engine = engine;', ''],
    ['await capture.release();',''],
    ["live.length === 0 ? text : ''",'text'],
    ['if (ticket !== this.ticket) { return; }',''],
    ['this.remainder = new Uint8Array(0);',''],
    ["detail.startsWith('code=3 ')",'false'],
    ['this.endpoint !== timer','false'],
    ['await engine.finish(2000);',''],
    ['this.engine = undefined; // finish','// finish'],
    ['padded.set(this.remainder);','']
  ]) {
    const mutant=source.replace(from,to);
    assert.notEqual(mutant,source);
    await assert.rejects(verify(mutant),assert.AssertionError,from);
  }
}
console.log('PASS MOSS 单句语音：授权、租约、分帧、终稿、取消、停麦失败与迟到终稿隔离');
