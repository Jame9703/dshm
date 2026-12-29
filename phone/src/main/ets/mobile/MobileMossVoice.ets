import type { common } from '@kit.AbilityKit';
import { HeadsetVoiceController, SystemSpeechRecognizer } from 'platform';
import type { SystemSpeechEvents } from 'platform';
import { MOBILE_DICTATION_CHUNK_BYTES, MOBILE_DICTATION_MAX_MS, MOBILE_DICTATION_PERMISSION_GRANTED, MobileDictationSystemEnv } from './MobileDictation';
import type { MobileDictationCapture } from './MobileDictation';

/** 每次收音使用独立监听器，迟到的旧识别事件不能转交给新一轮。 */
class MossSpeechEvents implements SystemSpeechEvents {
  private readonly partial: (text: string) => void;
  private readonly ended: (text: string) => void;
  private readonly boundary: (ending: boolean) => void;
  private heard: boolean = false;

  constructor(partial: (text: string) => void, ended: (text: string) => void,
    boundary: (ending: boolean) => void) {
    this.partial = partial;
    this.ended = ended;
    this.boundary = boundary;
  }

  onTranscript(live: string, text: string, isFinal?: boolean): void {
    // 系统空结果会沿用上一帧的 live 和 text，不能误把半句话作为终稿。
    if (isFinal === true) {
      this.ended(live.length === 0 ? text : '');
    } else if (text.trim().length > 0) {
      this.heard = true;
      this.partial(text);
    }
  }

  onState(state: string, detail: string): void {
    if (state === 'onEvent' && detail.startsWith('code=1 ')) {
      this.heard = true;
      this.boundary(false);
    } else if (state === 'onEvent' && detail.startsWith('code=3 ') && this.heard) {
      this.boundary(true);
    }
    if (state === 'onError' || state === 'onComplete' || state === 'finish-timeout') {
      this.ended('');
    }
  }
}

/** 前台单句收音。调用方先确认授权；这里只查权限，不主动弹窗或打断其它播放。 */
export class MobileMossVoice {
  private ticket: number = 0;
  private opening: Promise<boolean> | undefined = undefined;
  private closing: Promise<void> | undefined = undefined;
  private engine: SystemSpeechRecognizer | undefined = undefined;
  private capture: MobileDictationCapture | undefined = undefined;
  private remainder: Uint8Array = new Uint8Array(0);
  private timer: number = -1;
  private endpoint: number = -1;
  private finishing: Promise<void> | undefined = undefined;

  async start(context: common.UIAbilityContext, final: (text: string) => void, fail: () => void,
    preview: (text: string) => void): Promise<boolean> {
    if (this.opening || this.closing) { return false; }
    const ticket: number = ++this.ticket;
    let ready: boolean = false;
    const end = (text: string): void => {
      if (ticket !== this.ticket) { return; }
      // 同步作废本轮，再通知调用方；循环的 stop() 会等待同一份释放任务。
      this.stop().catch((_err: Object): void => {});
      if (!ready) { return; }
      if (text.trim()) { final(text); } else { fail(); }
    };
    const events = new MossSpeechEvents((text: string): void => {
      if (ticket === this.ticket && ready) { preview(text); }
    }, end, (ending: boolean): void => {
      if (ready && ticket === this.ticket && !this.finishing) {
        this.onBoundary(ticket, ending, end);
      }
    });
    const env = new MobileDictationSystemEnv(context);
    this.opening = Promise.resolve().then((): Promise<boolean> => this.open(ticket, env, events));
    try {
      const opened: boolean = await this.opening;
      if (ticket !== this.ticket) { return false; }
      if (!opened) {
        await this.stop();
        return false;
      }
      ready = true;
      this.timer = setTimeout((): void => { end(''); }, MOBILE_DICTATION_MAX_MS);
      return true;
    } catch (_err) {
      if (ticket === this.ticket) { await this.stop(); }
      return false;
    }
  }

  private authorized(env: MobileDictationSystemEnv): boolean {
    return env.checkMicPermission() === MOBILE_DICTATION_PERMISSION_GRANTED &&
      !HeadsetVoiceController.sharedInstance().isEnabled();
  }

  private async open(ticket: number, env: MobileDictationSystemEnv, events: MossSpeechEvents): Promise<boolean> {
    if (ticket !== this.ticket || !this.authorized(env) || env.isEngineBusy()) { return false; }
    const engine = new SystemSpeechRecognizer('short', events);
    await engine.start();
    // 只有成功抢到平台租约后才拥有 cancel 权。启动失败时由平台自己回收。
    this.engine = engine;
    if (ticket !== this.ticket || !this.authorized(env)) { return false; }
    const capture: MobileDictationCapture = env.createCapture();
    this.capture = capture;
    await capture.start((chunk: Uint8Array): void => {
      if (ticket === this.ticket && !this.finishing) { this.feed(ticket, engine, chunk); }
    });
    return ticket === this.ticket && this.authorized(env);
  }

  private feed(ticket: number, engine: SystemSpeechRecognizer, chunk: Uint8Array): void {
    const pcm = new Uint8Array(this.remainder.length + chunk.length);
    pcm.set(this.remainder);
    pcm.set(chunk, this.remainder.length);
    let offset: number = 0;
    while (pcm.length - offset >= MOBILE_DICTATION_CHUNK_BYTES) {
      engine.writePcm(pcm.subarray(offset, offset + MOBILE_DICTATION_CHUNK_BYTES));
      if (ticket !== this.ticket) { return; }
      offset += MOBILE_DICTATION_CHUNK_BYTES;
    }
    this.remainder = pcm.slice(offset);
  }

  private onBoundary(ticket: number, ending: boolean, end: (text: string) => void): void {
    if (this.endpoint >= 0) {
      if (ending) { return; }
      clearTimeout(this.endpoint);
      this.endpoint = -1;
    }
    if (!ending) { return; }
    // 留出系统自然定稿的窗口。期间恢复说话即取消此次收尾。
    const timer: number = setTimeout((): void => {
      if (ticket !== this.ticket || this.endpoint !== timer || this.finishing) { return; }
      this.endpoint = -1;
      // 保留原任务给 stop()。收尾期间可能恰好收到系统终稿，释放失败仍须阻止发送。
      this.finishing = this.finishSpeech(ticket);
      this.finishing.then((): void => { end(''); }, (): void => { end(''); });
    }, 220);
    this.endpoint = timer;
  }

  private async finishSpeech(ticket: number): Promise<void> {
    const capture = this.capture;
    this.capture = undefined;
    if (capture) { await capture.release(); }
    const engine = this.engine;
    if (ticket !== this.ticket || !engine) { return; }
    if (this.remainder.length > 0) {
      const padded = new Uint8Array(MOBILE_DICTATION_CHUNK_BYTES);
      padded.set(this.remainder);
      engine.writePcm(padded);
      if (ticket !== this.ticket) { return; }
    }
    this.engine = undefined; // finish 会自行归还租约，stop 不再调用 cancel。
    try {
      // 超时也可能返回预览文字。只有监听器收到明确非空终稿才允许发送。
      await engine.finish(2000);
    } catch (_err) {
      engine.cancel();
    }
  }

  stop(): Promise<void> {
    if (this.closing) { return this.closing; }
    const opening = this.opening;
    if (!opening) { return Promise.resolve(); }
    this.ticket++;
    if (this.timer >= 0) { clearTimeout(this.timer); }
    if (this.endpoint >= 0) { clearTimeout(this.endpoint); }
    this.endpoint = -1;
    this.timer = -1;
    this.remainder = new Uint8Array(0);
    this.closing = this.release(opening).finally((): void => {
      this.opening = undefined;
      this.closing = undefined;
    });
    return this.closing;
  }

  private async release(opening: Promise<boolean>): Promise<void> {
    // 创建或启动中的录音器也要等启动落定，防止先 release 后 start。
    try { await opening; } catch (_err) { /* 仍需回收已获取的资源。 */ }
    try {
      if (this.finishing) { await this.finishing; }
      const capture = this.capture;
      if (capture) { await capture.release(); }
    } finally {
      this.finishing = undefined;
      this.capture = undefined;
      const engine = this.engine;
      this.engine = undefined;
      engine?.cancel();
    }
  }
}
