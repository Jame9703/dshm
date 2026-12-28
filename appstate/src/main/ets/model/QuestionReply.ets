/**
 * .52 用户提问回执投影（对齐 dsh-client-ui-user-questions/src/client/question-reply.ts）。
 *
 * 仅投影已结算的历史问答：原生 ask_user_question 调用/结果、PTC 子调用、以及迟到的
 * user-question-reply 用户消息。普通用户消息、计划审批、待答/失败/畸形帧不产生回执，
 * 通用工具卡保持原样。每个事件在投影时只解析一次，跨分页合并只合并已缓存状态。
 */
import { getArray, getBoolean, getField, getRecord, getString, parseJson } from 'connection';
import type { TrajectoryItem } from './Trajectory';

/** 一条已答问题：id/题干来自问题原文，values 为选项后加裁剪后的非空自定义回答。 */
export interface AnsweredQuestion {
  id: string;
  header: string;
  question: string;
  values: string[];
}

interface QrQuestion {
  id: string;
  header: string;
  question: string;
}

interface QrAnswer {
  id: string;
  selected: string[];
  custom: string;
}

interface QrCandidate {
  answers: QrAnswer[];
}

interface QrState {
  callId: string;
  hasPrompt: boolean;
  questions: QrQuestion[] | null;
  promptSeq: number;
  hasResult: boolean;
  resultSeq: number;
  resultShapeOk: boolean;
  resultText: string;
  candidateParsed: boolean;
  candidate: QrCandidate | null;
}

const QR_STATES: WeakMap<TrajectoryItem, QrState> = new WeakMap<TrajectoryItem, QrState>();

function qrMakeState(callId: string): QrState {
  return {
    callId: callId,
    hasPrompt: false,
    questions: null,
    promptSeq: -1,
    hasResult: false,
    resultSeq: -1,
    resultShapeOk: false,
    resultText: '',
    candidateParsed: false,
    candidate: null
  };
}

function qrString(value: Object | undefined): string | undefined {
  if (value !== undefined && value !== null && typeof value === 'string') {
    return value;
  }
  return undefined;
}

function qrQuestions(value: Object | undefined): QrQuestion[] | null {
  const raw: Object[] | undefined = getArray(value, 'questions');
  if (raw === undefined || raw.length === 0) {
    return null;
  }
  const ids: Set<string> = new Set<string>();
  const out: QrQuestion[] = [];
  for (let i = 0; i < raw.length; i++) {
    const question: Object = raw[i];
    const id: string | undefined = getString(question, 'id');
    const text: string | undefined = getString(question, 'question');
    if (id === undefined || text === undefined || ids.has(id)) {
      return null;
    }
    const intent: Object | undefined = getRecord(question, 'intent');
    if (intent !== undefined && getString(intent, 'kind') === 'plan-review') {
      return null;
    }
    ids.add(id);
    out.push({ id: id, header: getString(question, 'header') ?? '', question: text });
  }
  return out;
}

function qrCandidateOf(text: string): QrCandidate | null {
  const value: Object | undefined = parseJson(text);
  if (value === undefined || getBoolean(value, 'pending') === true) {
    return null;
  }
  const raw: Object[] | undefined = getArray(value, 'answers');
  if (raw === undefined) {
    return null;
  }
  const ids: Set<string> = new Set<string>();
  const answers: QrAnswer[] = [];
  for (let i = 0; i < raw.length; i++) {
    const answer: Object = raw[i];
    const id: string | undefined = getString(answer, 'id');
    if (id === undefined || ids.has(id)) {
      return null;
    }
    const rawSelected: Object[] | undefined = getArray(answer, 'selected');
    if (rawSelected === undefined) {
      return null;
    }
    const selected: string[] = [];
    for (let j = 0; j < rawSelected.length; j++) {
      const item: Object = rawSelected[j];
      const label: string | undefined = qrString(item);
      if (label === undefined) {
        return null;
      }
      selected.push(label);
    }
    let custom: string = '';
    const rawCustom: Object | undefined = getField(answer, 'custom');
    if (rawCustom !== undefined) {
      const parsed: string | undefined = qrString(rawCustom);
      if (parsed === undefined) {
        return null;
      }
      custom = parsed;
    }
    ids.add(id);
    answers.push({ id: id, selected: selected, custom: custom });
  }
  return { answers: answers };
}

function qrReplyOf(questions: QrQuestion[], candidate: QrCandidate): AnsweredQuestion[] | undefined {
  if (candidate.answers.length !== questions.length) {
    return undefined;
  }
  const byId: Map<string, QrAnswer> = new Map<string, QrAnswer>();
  for (let i = 0; i < candidate.answers.length; i++) {
    const answer: QrAnswer = candidate.answers[i];
    if (byId.has(answer.id)) {
      return undefined;
    }
    byId.set(answer.id, answer);
  }
  const out: AnsweredQuestion[] = [];
  for (let i = 0; i < questions.length; i++) {
    const question: QrQuestion = questions[i];
    const answer: QrAnswer | undefined = byId.get(question.id);
    if (answer === undefined) {
      return undefined;
    }
    const values: string[] = answer.selected.slice();
    const custom: string = answer.custom.trim();
    if (custom.length > 0) {
      values.push(custom);
    }
    out.push({ id: question.id, header: question.header, question: question.question, values: values });
  }
  return out;
}

function qrSettle(state: QrState): AnsweredQuestion[] | undefined {
  if (!state.hasPrompt || state.questions === null || !state.hasResult || !state.resultShapeOk) {
    return undefined;
  }
  if (!state.candidateParsed) {
    state.candidateParsed = true;
    state.candidate = qrCandidateOf(state.resultText);
  }
  if (state.candidate === null) {
    return undefined;
  }
  return qrReplyOf(state.questions, state.candidate);
}

function qrPutResult(state: QrState, seq: number, owner: Object): void {
  const isError: boolean = getBoolean(owner, 'isError') === true;
  const content: Object[] | undefined = getArray(owner, 'content');
  let shapeOk: boolean = false;
  let text: string = '';
  if (!isError && content !== undefined && content.length === 1
    && getString(content[0], 'type') === 'text') {
    const value: string | undefined = getString(content[0], 'text');
    if (value !== undefined) {
      shapeOk = true;
      text = value;
    }
  }
  state.hasResult = true;
  state.resultSeq = seq;
  state.resultShapeOk = shapeOk;
  state.resultText = text;
  state.candidateParsed = false;
  state.candidate = null;
}

/**
 * 投影一条与工具相关的事件到条目的隐藏问答状态，并在信息足够时写入 questionReply。
 * 仅对 tool/call、tool/result、tool/ptc-dispatch(-start) 生效；其余事件无操作。
 */
export function applyQuestionEvent(item: TrajectoryItem, eventType: string, event: Object,
  data: Object | undefined, seq: number): void {
  if (data === undefined) {
    return;
  }
  if (eventType === 'tool/call') {
    if (getString(data, 'name') !== 'ask_user_question') {
      return;
    }
    const callId: string | undefined = getString(data, 'callId');
    if (callId === undefined || callId.length === 0) {
      return;
    }
    const state: QrState = qrMakeState(callId);
    const raw: string | undefined = getString(data, 'arguments');
    state.hasPrompt = true;
    state.promptSeq = seq;
    state.questions = raw === undefined ? null : qrQuestions(parseJson(raw));
    QR_STATES.set(item, state);
    const reply: AnsweredQuestion[] | undefined = qrSettle(state);
    if (reply !== undefined) {
      item.questionReply = reply;
    }
    return;
  }
  if (eventType === 'tool/ptc-dispatch-start' || eventType === 'tool/ptc-dispatch') {
    if (getString(data, 'name') !== 'ask_user_question') {
      return;
    }
    const subCallId: string | undefined = getString(data, 'subCallId');
    if (subCallId === undefined || subCallId.length === 0) {
      return;
    }
    const state: QrState = qrMakeState(subCallId);
    state.hasPrompt = true;
    state.promptSeq = seq;
    state.questions = qrQuestions(getField(data, 'arguments'));
    if (eventType === 'tool/ptc-dispatch') {
      qrPutResult(state, seq, data);
    }
    QR_STATES.set(item, state);
    const reply: AnsweredQuestion[] | undefined = qrSettle(state);
    if (reply !== undefined) {
      item.questionReply = reply;
    }
    return;
  }
  if (eventType === 'tool/result') {
    if (getString(event, 'surfaceOp') !== 'append') {
      return;
    }
    const message: Object | undefined = getRecord(data, 'message');
    if (message === undefined) {
      return;
    }
    const source: Object | undefined = getRecord(message, 'source');
    const callId: string | undefined = getString(source, 'callId');
    if (callId === undefined || callId.length === 0) {
      return;
    }
    const state: QrState = qrMakeState(callId);
    qrPutResult(state, seq, message);
    QR_STATES.set(item, state);
    const reply: AnsweredQuestion[] | undefined = qrSettle(state);
    if (reply !== undefined) {
      item.questionReply = reply;
    }
  }
}

function qrLatePairs(text: string): AnsweredQuestion[] {
  const value: Object | undefined = parseJson(text);
  const rawQuestions: Object[] | undefined = getArray(value, 'questions');
  if (rawQuestions === undefined) {
    return [];
  }
  const questions: QrQuestion[] = [];
  for (let i = 0; i < rawQuestions.length; i++) {
    const question: Object = rawQuestions[i];
    const id: string | undefined = getString(question, 'id');
    const prompt: string | undefined = getString(question, 'question');
    if (id === undefined || prompt === undefined) {
      continue;
    }
    questions.push({ id: id, header: getString(question, 'header') ?? '', question: prompt });
  }
  const rawAnswers: Object[] | undefined = getArray(value, 'answers');
  const answers: QrAnswer[] = [];
  if (rawAnswers !== undefined) {
    for (let i = 0; i < rawAnswers.length; i++) {
      const answer: Object = rawAnswers[i];
      const id: string | undefined = getString(answer, 'id');
      const rawSelected: Object[] | undefined = getArray(answer, 'selected');
      if (id === undefined || rawSelected === undefined) {
        continue;
      }
      const selected: string[] = [];
      for (let j = 0; j < rawSelected.length; j++) {
        const label: string | undefined = qrString(rawSelected[j]);
        if (label !== undefined) {
          selected.push(label);
        }
      }
      const custom: string = getString(answer, 'custom') ?? '';
      answers.push({ id: id, selected: selected, custom: custom });
    }
  }
  const out: AnsweredQuestion[] = [];
  for (let i = 0; i < questions.length; i++) {
    const question: QrQuestion = questions[i];
    let found: QrAnswer | undefined = undefined;
    for (let j = 0; j < answers.length; j++) {
      if (answers[j].id === question.id) {
        found = answers[j];
        break;
      }
    }
    const values: string[] = found === undefined ? [] : found.selected.slice();
    const custom: string = found === undefined ? '' : found.custom.trim();
    if (custom.length > 0) {
      values.push(custom);
    }
    out.push({ id: question.id, header: question.header, question: question.question, values: values });
  }
  return out;
}

/** 仅按结构化来源识别迟到的 user-question-reply（追加面、answered、callId 为字符串）。 */
export function lateQuestionReply(eventType: string, event: Object,
  data: Object | undefined): AnsweredQuestion[] | undefined {
  if (eventType !== 'user/message' || getString(event, 'surfaceOp') !== 'append' || data === undefined) {
    return undefined;
  }
  const source: Object | undefined = getRecord(data, 'source');
  if (source === undefined || getString(source, 'kind') !== 'user-question-reply'
    || getString(source, 'outcome') !== 'answered' || getString(source, 'callId') === undefined) {
    return undefined;
  }
  const blocks: Object[] | undefined = getArray(data, 'content');
  let text: string = '';
  if (blocks !== undefined) {
    for (let i = 0; i < blocks.length; i++) {
      if (getString(blocks[i], 'type') === 'text') {
        text = getString(blocks[i], 'text') ?? '';
        break;
      }
    }
  }
  return qrLatePairs(text);
}

/** 合并同一 callId 的调用/结果状态；按事件序号保留最早的 prompt 与最新的 result。 */
export function mergeQuestionReply(previous: TrajectoryItem, next: TrajectoryItem,
  merged: TrajectoryItem): AnsweredQuestion[] | undefined {
  const a: QrState | undefined = QR_STATES.get(previous);
  const b: QrState | undefined = QR_STATES.get(next);
  if (a === undefined && b === undefined) {
    return next.questionReply !== undefined ? next.questionReply : previous.questionReply;
  }
  let prompt: QrState | undefined = undefined;
  if (a !== undefined && a.hasPrompt && b !== undefined && b.hasPrompt) {
    prompt = b.promptSeq < a.promptSeq ? b : a;
  } else if (a !== undefined && a.hasPrompt) {
    prompt = a;
  } else if (b !== undefined && b.hasPrompt) {
    prompt = b;
  }
  let result: QrState | undefined = undefined;
  if (a !== undefined && a.hasResult && b !== undefined && b.hasResult) {
    if (a.resultSeq > b.resultSeq) {
      result = a;
    } else if (b.resultSeq > a.resultSeq) {
      result = b;
    } else {
      result = a.candidateParsed && !b.candidateParsed ? a : b;
    }
  } else if (a !== undefined && a.hasResult) {
    result = a;
  } else if (b !== undefined && b.hasResult) {
    result = b;
  }
  const state: QrState = qrMakeState(prompt !== undefined ? prompt.callId
    : (result !== undefined ? result.callId : ''));
  if (prompt !== undefined) {
    state.hasPrompt = true;
    state.promptSeq = prompt.promptSeq;
    state.questions = prompt.questions;
  }
  if (result !== undefined && (prompt === undefined || prompt.callId === result.callId)) {
    state.hasResult = true;
    state.resultSeq = result.resultSeq;
    state.resultShapeOk = result.resultShapeOk;
    state.resultText = result.resultText;
    state.candidateParsed = result.candidateParsed;
    state.candidate = result.candidate;
    if (state.callId.length === 0) {
      state.callId = result.callId;
    }
  }
  QR_STATES.set(merged, state);
  return qrSettle(state);
}