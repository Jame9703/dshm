#!/usr/bin/env node
/** 在隔离 VM 中运行实际 ArkTS，不创建音频设备，不访问真实会话。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../platform/src/main/ets/system/ReadAloud.ets', import.meta.url), 'utf8');
const shell = readFileSync(new URL('../phone/src/main/ets/mobile/MobileShell.ets', import.meta.url), 'utf8');
const states = { PLAYING: 1, PAUSED: 2, COMPLETED: 3, WAITING: 4, NOT_IN_READ_LIST: 5 };
const settle = () => new Promise(resolve => setImmediate(resolve));
const fail = () => { throw new Error('mock failure'); };

function harness(code, options = {}) {
  const h = { timers: [], starts: [], engines: [], renderers: [], wakeups: 0, releases: 0 };
  const reader = {
    init: options.init ?? (async () => {}),
    on(type, callback) { assert.equal(type, 'stateChange'); h.listener = callback; },
    off(type, callback) { assert.equal(type, 'stateChange'); if (callback === h.listener) h.listener = undefined; },
    async start(list, id) {
      h.starts.push(id);
      assert.equal(list[0].id, id);
      if (options.readerFailure) fail();
    },
    stop: options.stop ?? (async () => {}),
    async release() { h.releases++; }
  };
  const audio = {
    AudioSamplingRate: {}, AudioChannel: {}, AudioSampleFormat: {}, AudioEncodingType: {}, StreamUsage: {},
    AudioDataCallbackResult: { INVALID: -1, VALID: 0 },
    async createAudioRenderer() {
      if (options.legacy) fail();
      const renderer = {
        stops: 0, released: false,
        on(type, callback) { assert.equal(type, 'writeData'); this.write = callback; },
        start: options.startRenderer ?? (async () => {}),
        async stop() { this.stops++; },
        async release() { this.released = true; }
      };
      h.renderers.push(renderer);
      await options.createRenderer;
      return renderer;
    }
  };
  const textToSpeech = {
    createEngine() {
      if (options.syncFailure) fail();
      if (options.asyncFailure) return Promise.reject(new Error('mock failure'));
      const engine = {
        closed: false, calls: [],
        setListener(callback) { this.events = callback; },
        speak(text, params) {
          this.calls.push(params.requestId);
          if (options.speakFailure || (options.pcmFailure && this.events.onData)) fail();
        },
        stop() { this.events.onStop(this.calls.at(-1), { type: 0 }); },
        shutdown() { this.closed = true; }
      };
      h.engines.push(engine);
      return Promise.resolve(options.createEngine).then(() => engine);
    }
  };
  h.tts = runInNewContext(code, {
    TextReader: reader, ReadStateCode: states, canIUse: () => options.reader ?? true,
    audio, textToSpeech, hilog: { info() {}, debug() {}, warn() {} },
    setTimeout(callback) { h.timers.push(callback); return h.timers.length; }
  });
  h.tts.setFinishHook(() => { h.wakeups++; });
  h.message = async () => {
    const log = [];
    const callback = state => log.push(state);
    const outcome = h.tts.start({}, '测试', false, callback);
    await settle();
    return { log, callback, outcome };
  };
  h.state = (id, state) => h.listener({ id, state });
  h.flush = () => h.timers.splice(0).forEach(callback => callback());
  return h;
}

async function verify(arkts) {
  const code = stripTypeScriptTypes(arkts.replace(/^import .*;$/gm, '').replace('export class', 'class')) +
    '\nReadAloud.sharedInstance()';
  const h = harness(code);
  const a = await h.message();
  assert.equal(a.outcome, 'started');
  const first = h.starts[0];
  assert.ok(first);
  h.state(first, states.NOT_IN_READ_LIST);
  h.state(first, states.WAITING);
  assert.deepEqual(a.log, []);
  h.state(first, states.PLAYING);
  h.state(first, states.PAUSED);
  h.state(first, states.PLAYING);
  const b = await h.message();
  assert.deepEqual(a.log, ['playing', 'paused', 'playing', 'cancelled']);
  h.tts.stop(a.callback);
  h.state(first, states.COMPLETED);
  assert.deepEqual(b.log, []);
  const second = h.starts[1];
  h.state(second, states.PLAYING);
  h.state(second, states.COMPLETED);
  h.state(second, states.NOT_IN_READ_LIST);
  assert.deepEqual(b.log, ['playing', 'completed']);
  for (const terminal of [states.WAITING, states.NOT_IN_READ_LIST]) {
    const active = await h.message();
    h.state(h.starts.at(-1), states.PLAYING);
    h.state(h.starts.at(-1), terminal);
    assert.deepEqual(active.log, ['playing', 'cancelled']);
  }
  assert.equal(h.wakeups, 0, '消息朗读不能唤醒陪伴模式');
  h.tts.start({}, '陪伴', true);
  await settle();
  h.tts.stop(b.callback);
  h.state(h.starts.at(-1), states.COMPLETED);
  assert.equal(h.wakeups, 1, '陪伴模式仍有自己的结束回调');

  const pending = Promise.withResolvers();
  const late = harness(code, { init: () => pending.promise });
  const old = await late.message();
  late.tts.release();
  assert.deepEqual(old.log, ['cancelled']);
  const replacement = await late.message();
  pending.resolve();
  await settle();
  assert.equal(late.releases, 1);
  assert.equal(late.starts.length, 1, '卸载后旧初始化不得发起播放');
  late.state(late.starts[0], states.COMPLETED);
  assert.deepEqual(replacement.log, ['completed']);
  await late.tts.releaseForVoice();
  assert.equal(late.listener, undefined);
  assert.equal(late.wakeups, 0);

  const stop = Promise.withResolvers();
  const switching = harness(code, { stop: () => stop.promise });
  const previous = await switching.message();
  const next = await switching.message();
  assert.deepEqual(previous.log, ['cancelled']);
  assert.equal(switching.starts.length, 1);
  stop.resolve();
  await settle();
  assert.equal(switching.starts.length, 2);
  switching.tts.stop(next.callback);
  assert.deepEqual(next.log, ['cancelled']);

  const pcm = harness(code, { readerFailure: true });
  const stream = await pcm.message();
  const engine = pcm.engines[0];
  const id = engine.calls[0];
  const renderer = pcm.renderers[0];
  pcm.state(id, states.COMPLETED);
  engine.events.onStart(id, {});
  engine.events.onData(id, Uint8Array.of(3, 4).buffer, { sequence: 1 });
  engine.events.onData(id, Uint8Array.of(1, 2).buffer, { sequence: 0 });
  engine.events.onComplete(id, { type: 0 });
  assert.equal(pcm.timers.length, 0, '尚有音频未写出，不应提前调度结束');
  pcm.flush();
  assert.deepEqual(stream.log, [], '合成完成时还未写出音频');
  const buffer = new ArrayBuffer(2);
  renderer.write(buffer);
  assert.deepEqual([...new Uint8Array(buffer)], [1, 2]);
  pcm.flush();
  assert.deepEqual(stream.log, ['playing']);
  renderer.write(buffer);
  assert.deepEqual([...new Uint8Array(buffer)], [3, 4]);
  pcm.flush();
  assert.deepEqual(stream.log, ['playing', 'completed']);
  const stale = await pcm.message();
  const staleId = engine.calls.at(-1);
  engine.events.onData(staleId, buffer, { sequence: 0 });
  renderer.write(buffer);
  engine.events.onComplete(staleId, { type: 0 });
  const fresh = await pcm.message();
  pcm.flush();
  engine.events.onError(staleId, 0, '');
  assert.deepEqual(stale.log, ['playing', 'cancelled']);
  assert.deepEqual(fresh.log, []);
  engine.events.onError(engine.calls.at(-1), 0, '');
  assert.deepEqual(fresh.log, ['failed']);
  assert.equal(pcm.wakeups, 0);

  const startRenderer = Promise.withResolvers();
  const waiting = harness(code, { reader: false, startRenderer: () => startRenderer.promise });
  const beforeStop = await waiting.message();
  waiting.tts.stop(beforeStop.callback);
  startRenderer.resolve();
  await settle();
  assert.equal(waiting.renderers[0].stops, 1);
  assert.equal(waiting.engines[0].calls.length, 0);
  for (const key of ['createRenderer', 'createEngine']) {
    const gate = Promise.withResolvers();
    const inactive = harness(code, { reader: false, [key]: gate.promise });
    const request = await inactive.message();
    inactive.tts.release();
    gate.resolve();
    await settle();
    assert.deepEqual(request.log, ['cancelled']);
    assert.equal(inactive.renderers[0].released, true);
    if (key === 'createEngine') assert.equal(inactive.engines[0].closed, true);
    assert.equal(inactive.wakeups, 0);
  }

  const legacy = harness(code, { reader: false, pcmFailure: true });
  const playback = await legacy.message();
  const builtin = legacy.engines[1];
  const rid = builtin.calls[0];
  legacy.engines[0].events.onError(rid, 0, '');
  builtin.events.onStart(rid, {});
  builtin.events.onComplete(rid, { type: 0 });
  assert.deepEqual(playback.log, ['playing']);
  builtin.events.onComplete(rid, { type: 1 });
  assert.deepEqual(playback.log, ['playing', 'completed']);
  const cancelled = await legacy.message();
  builtin.events.onStop(builtin.calls.at(-1), { type: 1 });
  assert.deepEqual(cancelled.log, ['cancelled']);
  const failed = await legacy.message();
  builtin.events.onError(builtin.calls.at(-1), 0, '');
  assert.deepEqual(failed.log, ['failed']);
  assert.equal(legacy.wakeups, 0);
  for (const key of ['syncFailure', 'asyncFailure', 'speakFailure']) {
    const broken = harness(code, { reader: false, legacy: true, [key]: true });
    const message = await broken.message();
    assert.deepEqual(message.log, ['failed'], key);
    assert.equal(broken.wakeups, 0);
  }
}

function verifyShell(text) {
  const methods = ['aboutToDisappear', 'stopReadAloud', 'clearUploadReport', 'toggleReadAloud'].map(name => {
    const found = text.match(new RegExp('^  (?:private )?' + name + '\\([^\\n]*\\n[\\s\\S]*?^  \\}', 'm'));
    assert.ok(found, name);
    return found[0];
  }).join('\n');
  const toasts = [];
  const Shell = runInNewContext(stripTypeScriptTypes('class Shell {\n' + methods + '\n}\nShell'), {
    speechText: text => text.trim(), $r: value => value, getContext: () => ({}), localized: (_ctx, text) => text
  });
  const noop = () => {};
  const ui = Object.assign(new Shell(), {
    active: true, detailOpen: true, composerKey: 'qa', visibleReply: entry => entry.text,
    getUIContext: () => ({ getHostContext: () => ({}), getPromptAction: () => ({ showToast: t => toasts.push(t) }) }),
    homeInput: { files: [] }, homeDrafts: new Map(), hub: { unsubscribe: noop }, suggestionBridge: { unbind: noop }
  });
  for (const name of ['cancelDictation', 'clearSuggestions', 'releaseHistoryImage', 'clearLocatedMessage',
    'cancelMobileScan', 'cancelSessionPressPrefetch', 'cancelComposerFocusRestore', 'releaseImeUnderlayHold',
    'cancelSessionSearchTimers', 'stopAccountPoll', 'stopOssPairPoll', 'cancelEffortAutoSave', 'stopEffortSnapMotion',
    'releaseEffortStarSync']) ui[name] = noop;
  const callbacks = [];
  let current;
  let synchronous = 'failed';
  ui.readAloud = {
    start(_context, _text, _hide, callback) {
      current = callback;
      callbacks.push(callback);
      if (synchronous) callback(synchronous);
      return 'started';
    },
    stop(callback) {
      if (callback && callback !== current) return;
      current = undefined;
      callback?.('cancelled');
    },
    release() { current = undefined; }
  };
  const entry = { id: 'same', text: '测试' };
  ui.toggleReadAloud(entry);
  assert.equal(toasts.length, 1);
  assert.equal(ui.readCallback, undefined);
  assert.equal(ui.readingEntryId, '');
  synchronous = 'completed';
  ui.toggleReadAloud(entry);
  assert.equal(ui.readingPhase, '');
  synchronous = '';
  ui.toggleReadAloud(entry);
  const old = current;
  assert.equal(ui.readingPhase, 'loading');
  current('playing');
  assert.equal(ui.readingPhase, 'playing');
  current('paused');
  assert.equal(ui.readingPhase, 'paused');
  ui.toggleReadAloud(entry);
  assert.equal(current, undefined);
  ui.toggleReadAloud(entry);
  old('failed');
  assert.equal(ui.readingPhase, 'loading', '同条消息重新播放后旧回调必须失效');
  assert.equal(toasts.length, 1);
  const last = current;
  current = noop;
  ui.aboutToDisappear();
  assert.equal(current, noop, '旧页面销毁不得停止其他入口的播放');
  assert.equal(ui.readCallback, undefined);
  last('failed');
  assert.equal(toasts.length, 1);
  assert.equal(ui.readingEntryId, '');
}

await verify(source);
verifyShell(shell);
if (process.argv.includes('--self-test')) {
  const mutations = [
    ['observer && this.requestObserver !== observer', 'false'],
    ['this.emitReading(cancelled, \'cancelled\');', ''],
    ['else { this.notifyFinished(); }', 'this.notifyFinished();'],
    ['state.id !== this.readerRequestId', 'false'],
    ['this.readerPlayingId === state.id &&', 'true &&'],
    ["this.emitReading(this.requestObserver, 'paused');", ''],
    ["this.emitReading(this.requestObserver, 'playing');", ''],
    ['this.duplexQueue.length > 0 || this.duplexPlayedBytes < this.duplexReceivedBytes', 'false'],
    ['this.duplexPlayedBytes === offset', 'true'],
    ['response.type !== 1', 'false'],
    ['await renderer.release();', ''],
    ['engine.shutdown();\n      return undefined;', 'return undefined;'],
    ['if (rid === this.duplexRequestId) { this.finishRequest(rid, \'failed\'); }', 'this.finishRequest(rid, \'failed\');']
  ];
  for (const [before, after] of mutations) {
    const mutated = source.replaceAll('\r\n', '\n').replace(before, after);
    assert.notEqual(mutated, source.replaceAll('\r\n', '\n'), '变异失效 ' + before);
    await assert.rejects(verify(mutated), assert.AssertionError, '未检出回归 ' + before);
  }
  const shellMutations = [
    ['this.readCallback !== callback ||', ''],
    ['try { this.readAloud.stop(callback); } catch (_err) { /* The engine may have been released. */ }', 'try { this.readAloud.stop(); } catch (_err) { /* The engine may have been released. */ }'],
    ["this.readingPhase = 'loading';", ''],
    ['this.stopReadAloud();\n    this.cancelEffortAutoSave();', 'this.cancelEffortAutoSave();']
  ];
  for (const [before, after] of shellMutations) {
    const original = shell.replaceAll('\r\n', '\n');
    const mutated = original.replace(before, after);
    assert.notEqual(mutated, original, '变异失效 ' + before);
    assert.throws(() => verifyShell(mutated), assert.AssertionError, '未检出回归 ' + before);
  }
  console.log('PASS 朗读生命周期自检，全部 ' + (mutations.length + shellMutations.length) + ' 项变异均已检出');
} else {
  console.log('PASS 消息朗读的播放、暂停、完成、取消、失败、降级和陪伴回调隔离');
}
