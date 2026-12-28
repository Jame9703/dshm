/**
 * 实时助手预览通道（仅手机端按需订阅）。
 *
 * 只消费 `session/follow` 的瞬态 assistant-stream 帧与重连快照基线，
 * 不写入持久轨迹、不触发中枢全量 notify、不保留工具调用参数。
 */

import { getArray, getNumber, getRecord, getString } from 'connection';

/** 实时预览视图：正文与思考分开，均为当前 attempt 的累积内容。 */
export interface LiveAssistantView {
  sessionId: string;
  attemptId: string;
  body: string;
  reasoning: string;
  reasoningActive?: boolean;
}

export type LiveAssistantListener = (view: LiveAssistantView | undefined) => void;

/** 诊断/测试用快照。 */
export interface LiveAssistantViewState {
  reasoning: string;
  text: string;
  active: boolean;
  settled: boolean;
}

export enum LiveAssistantSignal {
  NONE = 'none',
  UPDATED = 'updated',
  REVOKED = 'revoked',
  REBASELINE = 'rebaseline'
}

/** 首次有效内容立即发布，后续增量合并窗口。 */
export const LIVE_ASSISTANT_COALESCE_MS: number = 32;

export class LiveAssistant {
  private readonly coalesceMs: number;
  private sessionId: string = '';
  private hasAttempt: boolean = false;
  private attemptId: string = '';
  private startedAfterSeq: number = -1;
  private turn: number = -1;
  private step: number = -1;
  private nextIndex: number = 0;
  private pendingSeqs: Map<number, string> = new Map<number, string>();
  private pendingEvents: Map<number, Object> = new Map<number, Object>();
  private publishedSeqs: Set<number> = new Set<number>();
  private durableStaged: boolean = false;
  private hasSettled: boolean = false;
  private settledReasoning: string = '';
  private settledText: string = '';
  private closedBlocks: Set<number> = new Set<number>();
  private blockKinds: Map<number, string> = new Map<number, string>();
  private textBlocks: Map<number, string> = new Map<number, string>();
  private reasoningBlocks: Map<number, string> = new Map<number, string>();
  private timer: number = -1;
  private hasEmitted: boolean = false;
  private emittedSessionId: string = '';
  private emittedAttemptId: string = '';
  private emittedBody: string = '';
  private emittedReasoning: string = '';
  private emittedReasoningActive: boolean = false;
  private reasoningActive: boolean = false;
  private listeners: LiveAssistantListener[] = [];

  constructor(coalesceMs: number = LIVE_ASSISTANT_COALESCE_MS) {
    this.coalesceMs = coalesceMs;
  }

  /** 订阅预览；立即收到当前预览，返回取消订阅闭包。 */
  watch(listener: LiveAssistantListener): () => void {
    this.listeners.push(listener);
    listener(this.currentView());
    let active: boolean = true;
    return (): void => {
      if (!active) {
        return;
      }
      active = false;
      const next: LiveAssistantListener[] = [];
      for (let i = 0; i < this.listeners.length; i++) {
        if (this.listeners[i] !== listener) {
          next.push(this.listeners[i]);
        }
      }
      this.listeners = next;
    };
  }

  /** 中枢预览通道当前值（无有效流式内容时为 undefined）。 */
  currentView(): LiveAssistantView | undefined {
    if (!this.hasAttempt || this.durableStaged || this.hasSettled) {
      return undefined;
    }
    const body: string = joinBlocks(this.textBlocks);
    const reasoning: string = joinBlocks(this.reasoningBlocks);
    if (!hasNonWhitespace(body) && !hasNonWhitespace(reasoning)) {
      return undefined;
    }
    const view: LiveAssistantView = {
      sessionId: this.sessionId,
      attemptId: this.attemptId,
      body: body,
      reasoning: reasoning,
      reasoningActive: this.reasoningActive
    };
    return view;
  }

  /** 诊断/测试视图：落盘暂存时清空流式正文，落盘完成后暴露持久内容但绝不进入预览通道。 */
  view(): LiveAssistantViewState {
    if (this.durableStaged) {
      return {
        reasoning: '',
        text: '',
        active: this.hasAttempt,
        settled: true
      };
    }
    if (this.hasSettled) {
      return {
        reasoning: this.settledReasoning,
        text: this.settledText,
        active: this.hasAttempt,
        settled: true
      };
    }
    return {
      reasoning: joinBlocks(this.reasoningBlocks),
      text: joinBlocks(this.textBlocks),
      active: this.hasAttempt,
      settled: false
    };
  }

  isActive(): boolean {
    return this.hasAttempt;
  }

  isSettled(): boolean {
    return this.hasSettled || this.durableStaged;
  }

  /** 清空预览与计时器（切会话/主机、取消、流关闭等）。 */
  reset(sessionId: string): void {
    this.sessionId = sessionId;
    this.resetAllState();
    if (this.hasEmitted) {
      this.emitUndefined();
    }
  }

  /** 取消当前尝试与预览，监听者保留。 */
  cancel(): void {
    this.resetAllState();
    if (this.hasEmitted) {
      this.emitUndefined();
    }
  }

  /** 释放监听与计时器（中枢销毁）。 */
  dispose(): void {
    this.reset('');
    this.listeners = [];
  }

  /** 应用重建窗口与可选的 assistantStream 紧凑基线。 */
  replace(entries: Object[], baseline: Object | undefined): void {
    this.resetAllState();
    if (entries !== undefined) {
      for (let i = 0; i < entries.length; i++) {
        const event: Object | undefined = getRecord(entries[i], 'event');
        if (event === undefined) {
          continue;
        }
        const seq: number = getNumber(event, 'seq') ?? -1;
        if (seq >= 0) {
          this.publishedSeqs.add(seq);
        }
      }
    }
    if (baseline !== undefined) {
      const opening: Object | undefined = getRecord(baseline, 'activeAttempt');
      if (opening !== undefined) {
        const attemptId: string = getString(opening, 'attemptId') ?? '';
        const startedAfterSeq: number | undefined = getNumber(opening, 'startedAfterSeq');
        const turn: number | undefined = getNumber(opening, 'turn');
        const step: number | undefined = getNumber(opening, 'step');
        const nextIndex: number | undefined = getNumber(opening, 'nextIndex');
        if (attemptId.length > 0 && startedAfterSeq !== undefined && turn !== undefined
          && step !== undefined && nextIndex !== undefined
          && Number.isSafeInteger(nextIndex) && nextIndex >= 0) {
          this.hasAttempt = true;
          this.attemptId = attemptId;
          this.startedAfterSeq = startedAfterSeq;
          this.turn = turn;
          this.step = step;
          this.nextIndex = nextIndex;
          this.pendingSeqs.clear();
          this.pendingEvents.clear();
          this.durableStaged = false;
          this.clearSettled();
          this.clearLiveContent();
          this.foldCompactStream(opening);
        }
      }
    }
    this.syncEmittedImmediate();
  }

  /** 中枢快照入口：先绑定会话再重建。 */
  applySnapshot(sessionId: string, baseline: Object | undefined): void {
    this.sessionId = sessionId;
    this.replace([], baseline);
  }

  /** 消费一帧 assistant-stream。 */
  acceptFrame(frame: Object): LiveAssistantSignal {
    return this.handleFrame(frame);
  }

  handleFrame(frame: Object): LiveAssistantSignal {
    const type: string = getString(frame, 'type') ?? '';
    if (type === 'start') {
      return this.handleStart(frame);
    }
    if (type === 'chunk') {
      return this.handleChunkFrame(frame);
    }
    if (type === 'end') {
      return this.handleEndFrame(frame);
    }
    return LiveAssistantSignal.NONE;
  }

  /** 消费一条持久条目（`{type:'event',event}`）或裸事件。 */
  acceptDurable(entry: Object): LiveAssistantSignal {
    const wrapped: Object | undefined = getRecord(entry, 'event');
    const event: Object = wrapped !== undefined ? wrapped : entry;
    return this.applyDurable(event);
  }

  /** 消费一条持久事件：撤销同一 attempt 的预览。 */
  applyDurable(event: Object): LiveAssistantSignal {
    const type: string = getString(event, 'type') ?? '';
    const seq: number = getNumber(event, 'seq') ?? -1;
    const data: Object | undefined = getRecord(event, 'data');
    const turn: number | undefined = data === undefined ? undefined : getNumber(data, 'turn');
    const step: number | undefined = data === undefined ? undefined : getNumber(data, 'step');
    if (type === 'assistant/message' || type === 'assistant/attempt') {
      const surfaceOk: boolean = type !== 'assistant/message'
        || getString(event, 'surfaceOp') === 'append';
      if (!surfaceOk) {
        return LiveAssistantSignal.NONE;
      }
      if (!this.hasAttempt) {
        if (type === 'assistant/message') {
          if (seq >= 0 && this.publishedSeqs.has(seq)) {
            return LiveAssistantSignal.NONE;
          }
          if (seq >= 0) {
            this.publishedSeqs.add(seq);
          }
          this.adoptSettled(event);
          if (this.hasEmitted) {
            this.emitUndefined();
          }
        }
        return LiveAssistantSignal.NONE;
      }
      if (seq <= this.startedAfterSeq || turn === undefined || step === undefined
        || turn !== this.turn || step !== this.step) {
        return LiveAssistantSignal.NONE;
      }
      if (seq >= 0 && this.publishedSeqs.has(seq)) {
        return LiveAssistantSignal.NONE;
      }
      if (seq >= 0 && this.pendingSeqs.has(seq)) {
        return LiveAssistantSignal.REBASELINE;
      }
      if (seq >= 0) {
        this.pendingSeqs.set(seq, type);
        this.pendingEvents.set(seq, event);
      }
      this.durableStaged = true;
      const revoked: boolean = this.revokePreview();
      return revoked ? LiveAssistantSignal.REVOKED : LiveAssistantSignal.NONE;
    }
    if (type === 'step/end' || type === 'turn/end') {
      if (!this.hasAttempt) {
        return LiveAssistantSignal.NONE;
      }
      let match: boolean = false;
      if (type === 'step/end') {
        match = turn !== undefined && step !== undefined && turn === this.turn && step === this.step;
      } else {
        match = turn === undefined ? true : turn === this.turn;
      }
      if (!match) {
        return LiveAssistantSignal.NONE;
      }
      const revoked: boolean = this.revokePreview();
      this.clearAttemptState();
      return revoked ? LiveAssistantSignal.REVOKED : LiveAssistantSignal.NONE;
    }
    if (type === 'llm/retry') {
      if (this.hasAttempt || this.hasSettled || this.durableStaged || this.textBlocks.size > 0
        || this.reasoningBlocks.size > 0) {
        const revoked: boolean = this.revokePreview();
        this.clearAttemptState();
        this.clearSettled();
        return revoked ? LiveAssistantSignal.REVOKED : LiveAssistantSignal.NONE;
      }
      return LiveAssistantSignal.NONE;
    }
    return LiveAssistantSignal.NONE;
  }

  /** 立即合并待发布预览。 */
  flush(): void {
    this.cancelTimer();
    if (!this.hasAttempt) {
      return;
    }
    const view: LiveAssistantView | undefined = this.currentView();
    if (view === undefined) {
      if (this.hasEmitted) {
        this.emitUndefined();
      }
      return;
    }
    if (this.hasEmitted && this.sameAsEmitted(view)) {
      return;
    }
    this.emitView(view);
  }

  private handleStart(frame: Object): LiveAssistantSignal {
    const attemptId: string = getString(frame, 'attemptId') ?? '';
    const startedAfterSeq: number | undefined = getNumber(frame, 'startedAfterSeq');
    const turn: number | undefined = getNumber(frame, 'turn');
    const step: number | undefined = getNumber(frame, 'step');
    if (attemptId.length === 0 || startedAfterSeq === undefined || turn === undefined || step === undefined) {
      return LiveAssistantSignal.NONE;
    }
    if (this.hasAttempt || this.pendingSeqs.size > 0) {
      return this.triggerRebaseline();
    }
    this.cancelTimer();
    this.clearLiveContent();
    this.clearSettled();
    this.pendingSeqs.clear();
    this.pendingEvents.clear();
    if (this.hasEmitted) {
      this.emitUndefined();
    }
    this.hasAttempt = true;
    this.attemptId = attemptId;
    this.startedAfterSeq = startedAfterSeq;
    this.turn = turn;
    this.step = step;
    this.nextIndex = 0;
    this.durableStaged = false;
    return LiveAssistantSignal.NONE;
  }

  private handleChunkFrame(frame: Object): LiveAssistantSignal {
    const attemptId: string = getString(frame, 'attemptId') ?? '';
    const index: number | undefined = getNumber(frame, 'index');
    const chunk: Object | undefined = getRecord(frame, 'chunk');
    if (attemptId.length === 0 || index === undefined || chunk === undefined
      || !Number.isSafeInteger(index) || index < 0) {
      return LiveAssistantSignal.NONE;
    }
    if (!this.hasAttempt || this.attemptId !== attemptId) {
      return LiveAssistantSignal.NONE;
    }
    if (index !== this.nextIndex) {
      return this.triggerRebaseline();
    }
    this.nextIndex = index + 1;
    const changed: boolean = this.applyChunk(chunk);
    if (!changed) {
      return LiveAssistantSignal.NONE;
    }
    this.afterContentChanged();
    return LiveAssistantSignal.UPDATED;
  }

  private handleEndFrame(frame: Object): LiveAssistantSignal {
    const attemptId: string = getString(frame, 'attemptId') ?? '';
    const index: number | undefined = getNumber(frame, 'index');
    if (!this.hasAttempt || attemptId.length === 0 || attemptId !== this.attemptId) {
      return LiveAssistantSignal.NONE;
    }
    if (index === undefined || index !== this.nextIndex) {
      return this.triggerRebaseline();
    }
    const outcome: Object | undefined = getRecord(frame, 'outcome');
    const kind: string = outcome === undefined ? '' : (getString(outcome, 'kind') ?? '');
    if (kind === 'abandoned') {
      if (this.pendingSeqs.size !== 0) {
        return this.triggerRebaseline();
      }
      this.clearAttemptState();
      this.revokePreview();
      return LiveAssistantSignal.NONE;
    }
    if (kind === 'committed') {
      const seq: number | undefined = outcome === undefined ? undefined : getNumber(outcome, 'seq');
      const eventType: string = outcome === undefined ? '' : (getString(outcome, 'eventType') ?? '');
      if (seq === undefined) {
        return this.triggerRebaseline();
      }
      if (this.publishedSeqs.has(seq)) {
        this.clearAttemptState();
        return LiveAssistantSignal.NONE;
      }
      const pendingType: string | undefined = this.pendingSeqs.get(seq);
      const pendingEvent: Object | undefined = this.pendingEvents.get(seq);
      if (pendingType === undefined || pendingType !== eventType || pendingEvent === undefined) {
        return this.triggerRebaseline();
      }
      this.pendingSeqs.delete(seq);
      this.pendingEvents.delete(seq);
      this.publishedSeqs.add(seq);
      this.clearAttemptState();
      this.clearLiveContent();
      if (getString(pendingEvent, 'type') === 'assistant/message') {
        this.adoptSettled(pendingEvent);
      } else {
        this.clearSettled();
      }
      if (this.hasEmitted) {
        this.emitUndefined();
      }
      return LiveAssistantSignal.NONE;
    }
    return this.triggerRebaseline();
  }

  /** 持久事件只负责撤销预览，绝不接管或二次展示持久正文。 */
  private adoptSettled(_event: Object): void {
    this.durableStaged = false;
    this.hasSettled = true;
    this.settledReasoning = '';
    this.settledText = '';
    this.clearLiveContent();
  }

  private triggerRebaseline(): LiveAssistantSignal {
    this.cancelTimer();
    this.clearAttemptState();
    this.pendingSeqs.clear();
    this.pendingEvents.clear();
    this.clearLiveContent();
    this.clearSettled();
    if (this.hasEmitted) {
      this.emitUndefined();
    }
    return LiveAssistantSignal.REBASELINE;
  }

  private foldCompactStream(opening: Object): void {
    const maxChunks: number = getNumber(opening, 'nextIndex') ?? 0;
    const stream: Object[] | undefined = getArray(opening, 'stream');
    if (stream === undefined) {
      return;
    }
    let processed: number = 0;
    for (let i = 0; i < stream.length && processed < maxChunks; i++) {
      const record: Object = stream[i];
      const type: string = getString(record, 'type') ?? '';
      if (type === 'chunk') {
        const chunk: Object | undefined = getRecord(record, 'chunk');
        if (chunk !== undefined) {
          this.applyChunk(chunk);
        }
        processed += 1;
        continue;
      }
      if (type === 'text-chunks' || type === 'reasoning-chunks') {
        const index: number | undefined = getNumber(record, 'index');
        const texts: Object[] | undefined = getArray(record, 'texts');
        if (index === undefined || texts === undefined) {
          continue;
        }
        for (let j = 0; j < texts.length && processed < maxChunks; j++) {
          const member: Object = texts[j];
          if (typeof member === 'string') {
            const text: string = String(member);
            if (type === 'text-chunks') {
              this.appendPackedDelta(index, 'text', text);
            } else {
              this.appendPackedDelta(index, 'reasoning', text);
            }
          }
          processed += 1;
        }
        continue;
      }
      if (type === 'tool-call-chunks') {
        const args: Object[] | undefined = getArray(record, 'args');
        const count: number = args === undefined ? 0 : args.length;
        const callIndex: number | undefined = getNumber(record, 'index');
        if (count > 0 && callIndex !== undefined && !this.closedBlocks.has(callIndex)) {
          this.setReasoningActive(false);
        }
        processed += count;
      }
    }
  }

  private appendPackedDelta(index: number, kind: string, text: string): void {
    if (this.closedBlocks.has(index)) {
      return;
    }
    if (text.length > 0) {
      this.setReasoningActive(kind === 'reasoning');
    }
    const existingKind: string | undefined = this.blockKinds.get(index);
    if (existingKind === undefined || existingKind !== kind) {
      this.blockKinds.set(index, kind);
      if (kind === 'text') {
        this.textBlocks.set(index, text);
        this.reasoningBlocks.delete(index);
      } else {
        this.reasoningBlocks.set(index, text);
        this.textBlocks.delete(index);
      }
      return;
    }
    if (kind === 'text') {
      const previous: string | undefined = this.textBlocks.get(index);
      this.textBlocks.set(index, previous === undefined ? text : previous + text);
    } else {
      const previous: string | undefined = this.reasoningBlocks.get(index);
      this.reasoningBlocks.set(index, previous === undefined ? text : previous + text);
    }
  }

  private applyChunk(chunk: Object): boolean {
    const type: string = getString(chunk, 'type') ?? '';
    const index: number | undefined = getNumber(chunk, 'index');
    if (type === 'text-delta') {
      const text: string | undefined = getString(chunk, 'text');
      if (index === undefined || text === undefined || text.length === 0 || this.closedBlocks.has(index)) {
        return false;
      }
      this.setDelta(index, 'text', text);
      this.setReasoningActive(false);
      return true;
    }
    if (type === 'reasoning-delta') {
      const text: string | undefined = getString(chunk, 'text');
      if (index === undefined || text === undefined || text.length === 0 || this.closedBlocks.has(index)) {
        return false;
      }
      this.setDelta(index, 'reasoning', text);
      this.setReasoningActive(true);
      return true;
    }
    if (type === 'tool-call-delta') {
      if (index === undefined || this.closedBlocks.has(index)) {
        return false;
      }
      const activeChanged: boolean = this.setReasoningActive(false);
      return activeChanged;
    }
    if (type === 'block-start') {
      if (index === undefined || this.closedBlocks.has(index)) {
        return false;
      }
      const blockType: string = getString(chunk, 'blockType') ?? '';
      const activeChanged: boolean = this.setReasoningActive(blockType === 'reasoning');
      this.blockKinds.set(index, blockType);
      const removedText: boolean = this.textBlocks.delete(index);
      const removedReasoning: boolean = this.reasoningBlocks.delete(index);
      return activeChanged || removedText || removedReasoning;
    }
    if (type === 'block-end') {
      if (index === undefined || this.closedBlocks.has(index)) {
        return false;
      }
      this.closedBlocks.add(index);
      const block: Object | undefined = getRecord(chunk, 'block');
      const blockType: string = block === undefined ? '' : (getString(block, 'type') ?? '');
      const activeChanged: boolean = this.setReasoningActive(false);
      if (blockType === 'text') {
        const text: string | undefined = getString(block, 'text');
        if (text === undefined) {
          return activeChanged;
        }
        const changed: boolean = this.textBlocks.get(index) !== text || this.reasoningBlocks.has(index);
        this.blockKinds.set(index, 'text');
        this.textBlocks.set(index, text);
        this.reasoningBlocks.delete(index);
        return activeChanged || changed;
      }
      if (blockType === 'reasoning') {
        const text: string | undefined = getString(block, 'text');
        if (text === undefined) {
          return activeChanged;
        }
        const changed: boolean = this.reasoningBlocks.get(index) !== text || this.textBlocks.has(index);
        this.blockKinds.set(index, 'reasoning');
        this.reasoningBlocks.set(index, text);
        this.textBlocks.delete(index);
        return changed || activeChanged;
      }
      const removedText: boolean = this.textBlocks.delete(index);
      const removedReasoning: boolean = this.reasoningBlocks.delete(index);
      this.blockKinds.delete(index);
      return activeChanged || removedText || removedReasoning;
    }
    return false;
  }

  private setReasoningActive(active: boolean): boolean {
    if (this.reasoningActive === active) {
      return false;
    }
    this.reasoningActive = active;
    return true;
  }

  private setDelta(index: number, kind: string, text: string): void {
    const existingKind: string | undefined = this.blockKinds.get(index);
    if (existingKind === undefined || existingKind !== kind) {
      this.blockKinds.set(index, kind);
      if (kind === 'text') {
        this.textBlocks.set(index, text);
        this.reasoningBlocks.delete(index);
      } else {
        this.reasoningBlocks.set(index, text);
        this.textBlocks.delete(index);
      }
      return;
    }
    if (kind === 'text') {
      const previous: string | undefined = this.textBlocks.get(index);
      this.textBlocks.set(index, previous === undefined ? text : previous + text);
    } else {
      const previous: string | undefined = this.reasoningBlocks.get(index);
      this.reasoningBlocks.set(index, previous === undefined ? text : previous + text);
    }
  }

  private afterContentChanged(): void {
    if (!this.hasAttempt || this.durableStaged || this.hasSettled) {
      return;
    }
    if (!this.hasEmitted) {
      // 首个有效思考/正文立即发布；空段不进入预览。
      this.cancelTimer();
      const view: LiveAssistantView | undefined = this.currentView();
      if (view !== undefined) {
        this.emitView(view);
      }
      return;
    }
    // 高频增量只记脏并复用合并窗口，实际发布时再拼接排序并比对是否相同。
    if (this.timer < 0) {
      this.timer = setTimeout((): void => {
        this.timer = -1;
        this.flush();
      }, this.coalesceMs);
    }
  }

  private syncEmittedImmediate(): void {
    const view: LiveAssistantView | undefined = this.currentView();
    if (view === undefined) {
      if (this.hasEmitted) {
        this.emitUndefined();
      }
      return;
    }
    if (!this.hasEmitted || !this.sameAsEmitted(view)) {
      this.emitView(view);
    }
  }

  private revokePreview(): boolean {
    this.cancelTimer();
    this.clearLiveContent();
    if (!this.hasEmitted) {
      return false;
    }
    this.emitUndefined();
    return true;
  }

  private resetAllState(): void {
    this.cancelTimer();
    this.clearAttemptState();
    this.publishedSeqs.clear();
    this.clearLiveContent();
    this.clearSettled();
  }

  private clearAttemptState(): void {
    this.hasAttempt = false;
    this.attemptId = '';
    this.startedAfterSeq = -1;
    this.turn = -1;
    this.step = -1;
    this.nextIndex = 0;
    this.durableStaged = false;
    this.pendingSeqs.clear();
    this.pendingEvents.clear();
  }

  private clearLiveContent(): void {
    this.reasoningActive = false;
    this.textBlocks.clear();
    this.reasoningBlocks.clear();
    this.blockKinds.clear();
    this.closedBlocks.clear();
  }

  private clearSettled(): void {
    this.hasSettled = false;
    this.settledReasoning = '';
    this.settledText = '';
  }

  private cancelTimer(): void {
    if (this.timer >= 0) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
  }

  private sameAsEmitted(view: LiveAssistantView): boolean {
    const active: boolean = view.reasoningActive === true;
    return this.emittedSessionId === view.sessionId && this.emittedAttemptId === view.attemptId
      && this.emittedBody === view.body && this.emittedReasoning === view.reasoning
      && active === this.emittedReasoningActive;
  }

  private emitView(view: LiveAssistantView): void {
    this.hasEmitted = true;
    this.emittedSessionId = view.sessionId;
    this.emittedAttemptId = view.attemptId;
    this.emittedBody = view.body;
    this.emittedReasoning = view.reasoning;
    this.emittedReasoningActive = view.reasoningActive === true;
    this.notifyListeners(view);
  }

  private emitUndefined(): void {
    this.hasEmitted = false;
    this.emittedSessionId = '';
    this.emittedAttemptId = '';
    this.emittedBody = '';
    this.emittedReasoning = '';
    this.emittedReasoningActive = false;
    this.notifyListeners(undefined);
  }

  private notifyListeners(view: LiveAssistantView | undefined): void {
    const listeners: LiveAssistantListener[] = this.listeners.slice();
    for (let i = 0; i < listeners.length; i++) {
      listeners[i](view);
    }
  }
}

function hasNonWhitespace(text: string): boolean {
  return /\S/.test(text);
}

function joinBlocks(blocks: Map<number, string>): string {
  const keys: number[] = [];
  blocks.forEach((value: string, key: number): void => {
    keys.push(key);
  });
  keys.sort((a: number, b: number): number => a - b);
  let out: string = '';
  for (let i = 0; i < keys.length; i++) {
    const value: string | undefined = blocks.get(keys[i]);
    if (value !== undefined) {
      out += value;
    }
  }
  return out;
}