#!/usr/bin/env node
/** 仅在内存回放语音伴随的回调顺序，不启用设备、麦克风或模型。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { setImmediate as turn } from 'node:timers/promises';

const source = readFileSync(new URL('../phone/src/main/ets/mobile/MobileMossLoop.ets', import.meta.url), 'utf8');

function fixture(code) {
  const timers = new Map();
  let seq = 0;
  const Loop = runInNewContext(code, {
    setTimeout(callback, ms) {
      assert.equal(ms, 200);
      timers.set(++seq, callback);
      return seq;
    },
    clearTimeout(id) { timers.delete(id); }
  });
  const phases = [], sent = [], heard = [], spoken = [], scope = [];
  const state = { current:true, response:{state:'waiting'}, releases:0, stops:0 };
  const env = {
    replyTimeoutMs:200,
    current(session,owner) { scope.push([session,owner]); return state.current; },
    async listen(final,failed) { heard.push({final,failed}); return true; },
    async stopListening() { state.releases++; },
    async send(text) { sent.push(text); return true; },
    reply() { return state.response; },
    speak(text,done) { spoken.push({text,done}); return true; },
    stopSpeaking() { state.stops++; spoken.at(-1)?.done(true); },
    changed(phase,reason) { phases.push([phase,reason]); }
  };
  const loop = new Loop(env);
  const start = async () => {
    assert.equal(loop.start('session','host:generation:session'), true);
    await turn();
    assert.equal(loop.currentState(),'listening');
  };
  const idle = reason => {
    assert.equal(loop.currentState(),'idle');
    assert.deepEqual(phases.at(-1),['idle',reason]);
    assert.equal(timers.size,0);
  };
  return {loop,env,phases,sent,heard,spoken,scope,state,timers,start,idle};
}

async function verify(raw) {
  const code = stripTypeScriptTypes(raw.replaceAll('export ', '') + '\nMobileMossLoop');
  {
    const f = fixture(code);
    assert.equal(f.loop.start('session',''),false);
    f.state.current = false;
    assert.equal(f.loop.start('session','owner'),false);
    f.idle('context');
    assert.equal(f.heard.length,0);
    assert.equal(f.state.releases,0);
    f.state.current = true;
    assert.equal(f.loop.start('', 'home'),true,'首页允许占位，实际发送只在定稿后');
    assert.equal(f.loop.start('B','other'),false);
    await turn();
    assert.deepEqual(f.scope.at(-1),['','home']);
    assert.deepEqual(f.sent,[]);
    f.loop.stop();
    f.loop.stop();
    f.idle('stopped');
    assert.equal(f.state.releases,1);
  }
  {
    const f = fixture(code);
    const release = Promise.withResolvers();
    f.env.stopListening = () => { f.state.releases++; return release.promise; };
    await f.start();
    f.heard[0].final(' 原话\n第二行 ');
    f.heard[0].final('重复');
    assert.equal(f.state.releases,1,'识别终稿返回前同步停麦');
    assert.equal(f.loop.currentState(),'releasing');
    await turn();
    assert.deepEqual(f.sent,[],'释放完才可发送');
    release.resolve();
    await turn();
    assert.deepEqual(f.sent,[' 原话\n第二行 ']);
    assert.equal(f.loop.currentState(),'waiting');
    f.state.response = {state:'waiting',text:'流式片段'};
    f.loop.refresh();
    assert.equal(f.spoken.length,0);
    const oldTimer = [...f.timers.values()][0];
    f.state.response = {state:'ready',text:'最终回答'};
    f.loop.refresh();
    f.loop.refresh();
    f.heard[0].final('扬声器回声');
    assert.deepEqual(f.spoken.map(s=>s.text),['最终回答']);
    assert.equal(f.timers.size,0);
    assert.equal(f.heard.length,1,'播报完成前禁止续听');
    f.spoken[0].done(true);
    await turn();
    assert.equal(f.loop.currentState(),'listening');
    assert.equal(f.heard.length,2);
    f.heard[0].final('上一轮迟到');
    f.heard[0].failed();
    f.spoken[0].done(true);
    assert.equal(f.loop.currentState(),'listening');
    f.state.response = {state:'waiting'};
    f.heard[1].final('下一句');
    await turn();
    oldTimer();
    assert.equal(f.loop.currentState(),'waiting');
    assert.deepEqual(f.sent,[' 原话\n第二行 ','下一句']);
    [...f.timers.values()][0]();
    f.idle('timeout');
    assert.deepEqual(f.phases.map(p=>p[0]),[
      'starting','listening','releasing','sending','waiting','speaking',
      'starting','listening','releasing','sending','waiting','idle'
    ]);
  }
  for (const invalid of ['starting','listening','releasing','sending','waiting','speaking']) {
    for (const exit of ['stopped','context']) {
      const f = fixture(code);
      const pending = Promise.withResolvers();
      if (invalid==='starting') f.env.listen = (final,failed) => {
        f.heard.push({final,failed});
        return pending.promise;
      };
      if (invalid==='releasing') f.env.stopListening = () => pending.promise;
      if (invalid==='sending') f.env.send = text => { f.sent.push(text); return pending.promise; };
      if (invalid==='speaking') f.state.response = {state:'ready',text:'先到的终稿'};
      f.loop.start('sid','owner');
      await turn();
      if (invalid!=='starting' && invalid!=='listening') f.heard[0].final('本句');
      await turn();
      assert.equal(f.loop.currentState(),invalid);
      const old = f.heard[0];
      const attempts = f.sent.length;
      if (exit==='stopped') f.loop.stop();
      else { f.state.current=false; f.loop.refresh(); }
      f.idle(exit);
      assert.equal(f.state.stops,invalid==='speaking'?1:0);
      f.state.current=true;
      const opened = f.heard.length;
      f.env.listen = async (final,failed) => { f.heard.push({final,failed}); return true; };
      await f.start();
      old.final('旧会话');
      old.failed();
      pending.resolve(true);
      f.spoken[0]?.done(true);
      await turn();
      assert.equal(f.loop.currentState(),'listening');
      assert.equal(f.heard.length,opened+1);
      assert.equal(f.sent.length,attempts);
      f.loop.stop();
    }
  }
  for (const [kind,reason] of [
    ['denied','listen'],['engine','listen'],['empty','empty'],['release','release'],
    ['send','send'],['reject','send'],['failed','reply'],['blank','reply'],
    ['blocked','blocked'],['cancelled','speak'],['unsupported','speak']
  ]) {
    const f=fixture(code);
    if (kind==='denied') f.env.listen=async()=>false;
    if (kind==='release') f.env.stopListening=async()=>{throw Error();};
    if (kind==='send') f.env.send=async()=>false;
    if (kind==='reject') f.env.send=async()=>{throw Error();};
    if (kind==='failed' || kind==='blocked') f.state.response={state:kind,text:'不应播报'};
    if (kind==='blank') f.state.response={state:'ready',text:'  '};
    if (kind==='unsupported' || kind==='cancelled') f.state.response={state:'ready',text:'答复'};
    if (kind==='unsupported') f.env.speak=()=>false;
    f.loop.start('sid','owner');
    await turn();
    if (kind==='engine') f.heard[0].failed();
    else f.heard[0]?.final(kind==='empty'?'  ':'一句');
    await turn();
    if (kind==='cancelled') f.spoken[0].done(false);
    f.idle(reason);
    assert.equal(f.spoken.length,kind==='cancelled'?1:0);
    assert.ok(f.heard.length<=1);
    if (['denied','engine','empty','release'].includes(kind)) assert.deepEqual(f.sent,[]);
  }
}

await verify(source);
if (process.argv.includes('--self-test')) {
  for (const [from,to] of [
    ['ticket !== this.ticket','false'],
    ['if (this.env.current(this.session, this.owner))','if (true)'],
    ["this.phase !== 'listening'",'false'],
    ['await released;', 'await released.catch(() => {});'],
    ['this.env.send(text)','this.env.send(text.trim())'],
    ["if (result.state === 'blocked')", 'if (false)'],
    ["if (result.state !== 'ready' || !text.trim())","if (result.state !== 'ready')"],
    ["if (!ok) { this.finish('speak'); return; }",''],
    ['this.env.stopSpeaking();','']
  ]) {
    const changed = source.replace(from,to);
    assert.notEqual(changed,source);
    await assert.rejects(verify(changed),assert.AssertionError,from);
  }
}
console.log('PASS 前台语音伴随：单次发送、停麦、终稿、审批阻塞、中断与失效回调');
