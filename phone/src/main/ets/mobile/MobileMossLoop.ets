/** 前台语音伴随。只收识别终稿，不接触编辑器、附件、审批和设备控制。 */
export interface MobileMossReply {
  /** waiting 等本轮、ready 已结束、blocked 需人工处理、failed 无有效终稿。 */
  state: string;
  text?: string;
}

export interface MobileMossEnv {
  /** 同时校验前台、主机、会话和本次入口。首页占位由调用方绑定到首次创建的会话。 */
  current: (session: string, owner: string) => boolean;
  listen: (finalText: (text: string) => void, failed: () => void) => Promise<boolean>;
  stopListening: () => Promise<void>;
  /** 仅提交本句。调用方记录本轮起点，不使用输入框草稿。 */
  send: (text: string) => Promise<boolean>;
  /** 仅返回上次 send 对应的终稿，流式正文仍是 waiting。 */
  reply: () => MobileMossReply;
  speak: (text: string, done: (ok: boolean) => void) => boolean;
  stopSpeaking: () => void;
  changed: (phase: string, reason: string) => void;
  replyTimeoutMs?: number;
}

export class MobileMossLoop {
  private readonly env: MobileMossEnv;
  private phase: string = 'idle';
  private session: string = '';
  private owner: string = '';
  private ticket: number = 0;
  private deadline: number = -1;
  private micRequested: boolean = false;
  private speechRequested: boolean = false;

  constructor(env: MobileMossEnv) {
    this.env = env;
  }

  currentState(): string {
    return this.phase;
  }

  start(session: string, owner: string): boolean {
    if (this.phase !== 'idle' || !owner) { return false; }
    this.session = session;
    this.owner = owner;
    this.next();
    return this.phase !== 'idle';
  }

  /** 仅结束本次伴随，已经送达的模型轮次仍归会话管理。 */
  stop(): void {
    this.finish('stopped');
  }

  private clearDeadline(): void {
    if (this.deadline >= 0) {
      clearTimeout(this.deadline);
      this.deadline = -1;
    }
  }

  private finish(reason: string): void {
    const previous: string = this.phase;
    if (previous === 'idle') { return; }
    // 先作废回调，避免麦克风或播报停止时同步回调再开一轮。
    this.ticket++;
    this.phase = 'idle';
    this.session = '';
    this.owner = '';
    this.clearDeadline();
    try {
      if (this.micRequested) {
        this.micRequested = false;
        this.env.stopListening().catch((_err: Object): void => {});
      } else if (this.speechRequested) {
        this.speechRequested = false;
        this.env.stopSpeaking();
      }
    } catch (_err) { /* 已结束，不重启录音。 */ }
    this.env.changed('idle', reason);
  }

  private valid(ticket: number): boolean {
    if (ticket !== this.ticket || this.phase === 'idle') { return false; }
    try {
      if (this.env.current(this.session, this.owner)) { return true; }
    } catch (_err) { /* 无法确认作用域时停止。 */ }
    this.finish('context');
    return false;
  }

  private enter(ticket: number, phase: string): boolean {
    this.phase = phase;
    this.env.changed(phase, '');
    return this.valid(ticket) && this.phase === phase;
  }

  private next(): void {
    const ticket: number = ++this.ticket;
    if (this.enter(ticket, 'starting')) {
      this.openMic(ticket);
    }
  }

  private async openMic(ticket: number): Promise<void> {
    const failed = (): void => {
      if (this.valid(ticket) && (this.phase === 'starting' || this.phase === 'listening')) {
        this.finish('listen');
      }
    };
    try {
      this.micRequested = true;
      const ok: boolean = await this.env.listen((text: string): void => {
        if (!this.valid(ticket) || this.phase !== 'listening') { return; }
        if (!text.trim()) { this.finish('empty'); return; }
        this.submit(ticket, text);
      }, failed);
      if (!this.valid(ticket) || this.phase !== 'starting') { return; }
      if (!ok) { this.finish('listen'); return; }
      this.enter(ticket, 'listening');
    } catch (_err) {
      failed();
    }
  }

  private async submit(ticket: number, text: string): Promise<void> {
    // 在识别终稿的同一个调用栈内停麦，阻止连续识别器自动开始下一句。
    this.phase = 'releasing';
    this.micRequested = false;
    try {
      const released: Promise<void> = this.env.stopListening();
      if (this.valid(ticket)) { this.env.changed('releasing', ''); }
      await released;
      if (!this.valid(ticket) || !this.enter(ticket, 'sending')) { return; }
      const sent: boolean = await this.env.send(text);
      if (!this.valid(ticket)) { return; }
      if (!sent) { this.finish('send'); return; }
      if (!this.enter(ticket, 'waiting')) { return; }
      this.deadline = setTimeout((): void => {
        if (this.valid(ticket) && this.phase === 'waiting') { this.finish('timeout'); }
      }, this.env.replyTimeoutMs ?? 180000);
      this.refresh();
    } catch (_err) {
      if (this.valid(ticket)) { this.finish(this.phase === 'releasing' ? 'release' : 'send'); }
    }
  }

  /** 每次会话快照更新时调用。发送回执和终稿到达的先后顺序均可。 */
  refresh(): void {
    const ticket: number = this.ticket;
    if (!this.valid(ticket) || this.phase !== 'waiting') { return; }
    let result: MobileMossReply;
    try {
      result = this.env.reply();
    } catch (_err) {
      this.finish('reply');
      return;
    }
    if (!this.valid(ticket) || this.phase !== 'waiting' || result.state === 'waiting') { return; }
    this.clearDeadline();
    if (result.state === 'blocked') { this.finish('blocked'); return; }
    const text: string = result.text ?? '';
    if (result.state !== 'ready' || !text.trim()) { this.finish('reply'); return; }
    if (!this.enter(ticket, 'speaking')) { return; }
    const done = (ok: boolean): void => {
      if (!this.valid(ticket) || this.phase !== 'speaking') { return; }
      if (!ok) { this.finish('speak'); return; }
      this.speechRequested = false;
      this.next();
    };
    try {
      this.speechRequested = true;
      if (!this.env.speak(text, done)) { done(false); }
    } catch (_err) {
      done(false);
    }
  }
}
