import { MobileSheetActions } from './MobileSheetActions';
import { ToolState } from 'appstate';
import type { TrajectoryItem, AskUserQuestionAnswerItem, PendingChoice, PendingItem, PendingQuestion, QuestionWait } from 'appstate';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { isNativeDark, Light, accentTint, neutralTint, neutralText } from './MobileTheme';
import type { MobileDraftStore } from './MobileDraftStore';
import { maskedDisplay, needsMask } from './MobileSecretDisplay';
import { MarkdownView } from './MarkdownView';

interface SavedQuestion {
  selected: string[];
  custom: string;
  skipped: boolean;
  remember: boolean;
}

interface QuestionProgress {
  ids: string[];
  index: number;
  wait: boolean;
  answers: SavedQuestion[];
}

function recommended(label: string): boolean {
  return /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i.test(label);
}

function labelWithoutBadge(label: string): string {
  return label.replace(/\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i, '') || label;
}

function choiceLabelPresent(question: PendingQuestion, label: string): boolean {
  if (label.length === 0) { return false; }
  for (let i = 0; i < question.choices.length; i++) {
    const choice: PendingChoice = question.choices[i];
    if (choice.id === label && choice.label === label) { return true; }
  }
  return false;
}

function legalApproval(question: PendingQuestion): boolean {
  const kind: string = question.approvalKind ?? '';
  if (kind !== 'cua-app-access' && kind !== 'cua-system-input') { return false; }
  if (question.id !== kind || question.planReview || question.allowFreeText || question.multiSelect) { return false; }
  if (question.canSkip) { return false; }
  const approve: string = question.approveLabel ?? '';
  const reject: string = question.rejectLabel ?? '';
  if (approve.length === 0 || reject.length === 0 || approve === reject) { return false; }
  return choiceLabelPresent(question, approve) && choiceLabelPresent(question, reject);
}

function rememberPairReady(question: PendingQuestion): boolean {
  if (!legalApproval(question)) { return false; }
  const allow: string = question.rememberApprove ?? '';
  const deny: string = question.rememberReject ?? '';
  const approve: string = question.approveLabel ?? '';
  const reject: string = question.rejectLabel ?? '';
  if (allow.length === 0 || deny.length === 0 || allow === deny) { return false; }
  if (allow === approve || allow === reject || deny === approve || deny === reject) { return false; }
  return choiceLabelPresent(question, allow) && choiceLabelPresent(question, deny);
}

function approvalLabelAllowed(question: PendingQuestion, label: string, remembered: boolean): boolean {
  if (!legalApproval(question)) { return true; }
  if (remembered && rememberPairReady(question)) {
    return label === (question.rememberApprove ?? '') || label === (question.rememberReject ?? '');
  }
  return label === (question.approveLabel ?? '') || label === (question.rejectLabel ?? '');
}

function savedApprovalValid(question: PendingQuestion, saved: SavedQuestion): boolean {
  if (!legalApproval(question)) { return true; }
  if (saved.skipped || saved.custom.trim().length > 0) { return false; }
  if (saved.selected.length !== 1) { return false; }
  if (saved.remember && !rememberPairReady(question)) { return false; }
  return approvalLabelAllowed(question, saved.selected[0], saved.remember);
}

function subjectIconUri(icon: string | undefined): string {
  if (icon === undefined) { return ''; }
  const value: string = icon.trim();
  if (value.length < 32 || value.length > 65536) { return ''; }
  let payload: string = '';
  if (value.indexOf('data:image/png;base64,') === 0) {
    payload = value.substring('data:image/png;base64,'.length);
    if (payload.indexOf('iVBORw0KGgo') !== 0) { return ''; }
  } else if (value.indexOf('data:image/jpeg;base64,') === 0) {
    payload = value.substring('data:image/jpeg;base64,'.length);
    if (payload.indexOf('/9j/') !== 0) { return ''; }
  } else {
    return '';
  }
  if (payload.length < 16 || payload.length % 4 !== 0) { return ''; }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) { return ''; }
  return value;
}

function initialAnswer(question: PendingQuestion): SavedQuestion {
  const selected: string[] = [];
  if (question.canSkip && !question.planReview) {
    for (let i = 0; i < question.choices.length && (question.multiSelect || i === 0); i++) {
      const choice: PendingChoice = question.choices[i];
      if (recommended(choice.label)) {
        selected.push(choice.id);
      }
    }
  }
  return { selected: selected, custom: '', skipped: false, remember: false };
}

const WITHDRAWN_MAX_CHARS: number = 65536;

function normalSkippableQuestion(question: PendingQuestion): boolean {
  return question.canSkip === true && !question.planReview && !question.approvalKind;
}

function answerChoiceLabel(question: PendingQuestion, id: string): string {
  let choice: PendingChoice | undefined = undefined;
  for (let i = 0; i < question.choices.length; i++) {
    if (question.choices[i].id === id) { choice = question.choices[i]; break; }
  }
  if (choice === undefined) { return ''; }
  const stripped: string = labelWithoutBadge(choice.label);
  for (let i = 0; i < question.choices.length; i++) {
    const other: PendingChoice = question.choices[i];
    if (other.id !== choice.id && other.label === stripped) { return choice.label; }
  }
  return stripped;
}

interface LegacyChoice {
  label: string;
  description?: string;
}

interface LegacyQuestion {
  id: string;
  header?: string;
  question: string;
  multi_select?: boolean;
  options?: LegacyChoice[];
}

interface LegacyArguments {
  questions: LegacyQuestion[];
}

// Legacy ask_user_question omits wait.callId. Link only a unique running
// call in the same session, never an old result with a similar title.
const legacyQuestions: WeakMap<PendingItem, string> = new WeakMap<PendingItem, string>();

export function legacyQuestionCall(item: PendingItem, rows: TrajectoryItem[]): string {
  if (item.questionCallId !== undefined || !item.questions?.length || item.questionContinued ||
    item.questions.some((q: PendingQuestion): boolean => !normalSkippableQuestion(q))) { return ''; }
  const known = legacyQuestions.get(item);
  if (known !== undefined) { return known; }
  let candidate: TrajectoryItem | undefined = undefined;
  for (const row of rows) {
    if (row.internal || row.toolName !== 'ask_user_question' || row.toolState !== ToolState.RUNNING) { continue; }
    if (candidate) { return ''; }
    candidate = row;
  }
  if (!candidate?.callId || !candidate.toolArgs || candidate.toolArgs.length > 65536) { return ''; }
  try {
    const args: LegacyArguments = JSON.parse(candidate.toolArgs);
    if (!Array.isArray(args.questions) || args.questions.length !== item.questions.length) { return ''; }
    for (let i = 0; i < args.questions.length; i++) {
      const raw = args.questions[i];
      const question = item.questions[i];
      const options: LegacyChoice[] = raw.options ?? [];
      if (raw.id !== question.id || raw.question !== question.title || (raw.header ?? '') !== question.header ||
        (raw.multi_select === true) !== question.multiSelect || !Array.isArray(options) ||
        options.length !== question.choices.length) { return ''; }
      for (let j = 0; j < options.length; j++) {
        if (options[j].label !== question.choices[j].label ||
          (options[j].description ?? '') !== question.choices[j].detail) { return ''; }
      }
    }
    legacyQuestions.set(item, candidate.callId);
    return candidate.callId;
  } catch (_err) { return ''; }
}

interface ReviewIntent {
  kind?: string;
  callId?: string;
  approve?: string;
}

interface ReviewPrompt {
  id?: string;
  detail?: string;
  intent?: ReviewIntent;
}

interface ReviewRequest {
  questions?: ReviewPrompt[];
}

// Plan review uses intent.callId, not wait.callId. Do not change the Hub's
// delivery identity or treat this as a resumable tool authorization.
export function reviewCallId(item: PendingItem): string {
  const question = item.questions?.[0];
  if (!question?.planReview || item.questions?.length !== 1 || question.id !== 'plan-review' ||
    question.approvalKind || question.multiSelect || !question.allowFreeText || !question.detail ||
    !item.raw || item.raw.length > 262144) { return ''; }
  try {
    const request: ReviewRequest = JSON.parse(item.raw);
    if (!Array.isArray(request?.questions) || request.questions.length !== 1) { return ''; }
    const raw = request.questions[0];
    const id = raw?.intent?.callId;
    if (raw?.id !== question.id || raw.detail !== question.detail || raw.intent?.kind !== 'plan-review' ||
      !question.approveLabel || raw.intent.approve !== question.approveLabel ||
      typeof id !== 'string' || !id.trim() || id.length > 512 || (item.questionCallId && item.questionCallId !== id)) {
      return '';
    }
    return id;
  } catch (_err) { return ''; }
}

interface ReviewMemo {
  owner: string;
  call: string;
  version: string;
  text: string;
  active: boolean;
}

interface StoredReview {
  call?: string;
  version?: string;
  text?: string;
}

const REVIEW_TEXT_MAX: number = 65536;
const REVIEW_RAW_MAX: number = 524288;

// 进程内只登记当前写者，避免迟到回调覆盖新意见；意见正文写入问答草稿存储，
// 重启后凭同一主机、会话、请求与计划版本找回。
// A new delivery replaces the writer, so a late callback cannot erase newer edits.
const reviewMemos: WeakMap<MobileDraftStore, ReviewMemo[]> = new WeakMap<MobileDraftStore, ReviewMemo[]>();

function reviewStoreKey(sessionId: string): string {
  return JSON.stringify(['plan-review', sessionId]);
}

function reviewVersion(detail: string): string {
  let a: number = 0x811c9dc5;
  let b: number = 0x9e3779b1;
  let c: number = 0x85ebca6b;
  for (let i: number = 0; i < detail.length; i++) {
    const code: number = detail.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ (code + i), 0x27d4eb2f) >>> 0;
    c = Math.imul(c + code, 0x165667b1) >>> 0;
  }
  return detail.length + '-' + a.toString(36) + '-' + b.toString(36) + '-' + c.toString(36);
}

function storedReviewText(call: string, version: string, text: string): string {
  if (text.length === 0) { return ''; }
  const record: StoredReview = { call: call, version: version, text: text };
  return JSON.stringify(record);
}

function restoredReviewText(raw: string | undefined, call: string, version: string): string {
  if (!raw || raw.length > REVIEW_RAW_MAX) { return ''; }
  try {
    const data: StoredReview = JSON.parse(raw);
    if (!data || data.call !== call || data.version !== version || typeof data.text !== 'string' ||
      data.text.length === 0 || data.text.length > REVIEW_TEXT_MAX || needsMask(data.text)) { return ''; }
    return data.text;
  } catch (_err) { return ''; }
}

@Observed
export class MobileQuestionDraft {
  questions: PendingQuestion[] = [];
  index: number = 0;
  selected: string[] = [];
  custom: string = '';
  skipped: boolean = false;
  remember: boolean = false;
  minimized: boolean = false;
  takingTime: boolean = false;
  submitting: boolean = false;
  failed: boolean = false;
  private saved: SavedQuestion[] = [];
  private picked: string[][] = [];
  private submissionKey: string = '';
  private concluded: boolean = false;
  private withdrawalDone: boolean = false;

  resumedWait?: () => void;
  private saveProgress?: (text: string) => void;
  private changed: boolean = false;

  // Host call IDs survive re-delivery. Local card IDs, question titles and event IDs do not.
  attach(item: PendingItem, host: string, store?: MobileDraftStore, opening?: Promise<void>): MobileQuestionDraft {
    if (this.questions.length === 1 && this.questions[0].planReview) {
      if (!this.saveProgress && !this.changed && store && item.sessionId && typeof host === 'string') {
        this.attachReview(item, host, store, opening);
      }
      return this;
    }
    const call = item.questionCallId;
    if (call === undefined && item.sessionId && store && !this.withdrawalDone &&
      this.questions.length > 0 && this.questions.every((q: PendingQuestion): boolean => normalSkippableQuestion(q))) {
      this.submissionKey = JSON.stringify([item.sessionId, '']);
      return this;
    }
    if (this.withdrawalDone || this.saveProgress || this.changed || typeof host !== 'string' || !item.sessionId || !call?.trim() || !store ||
      !this.questions.length || this.questions.some((q: PendingQuestion): boolean =>
        !!q.approvalKind || q.planReview || !q.canSkip)) { return this; }
    const key = JSON.stringify([item.sessionId, call]);
    this.submissionKey = key;
    this.saveProgress = (text: string): void => {
      store.put({ host: host, session: key, text: text, caret: 0, needsAttachments: false });
    };
    const load = (): void => {
      if (this.withdrawalDone || this.changed || this.submitting) { return; }
      const value = store.read(host, key);
      if (value) { this.loadProgress(value.text); }
    };
    if (opening) { opening.then(load).catch((_err: Object): void => {}); }
    else { load(); }
    return this;
  }

  private attachReview(item: PendingItem, host: string, store: MobileDraftStore, opening?: Promise<void>): void {
    const owner = JSON.stringify([host, item.sessionId]);
    const notes: ReviewMemo[] = reviewMemos.get(store) ?? [];
    const index = notes.findIndex((memo: ReviewMemo): boolean => memo.owner === owner);
    const prior = index < 0 ? undefined : notes.splice(index, 1)[0];
    if (prior !== undefined) { prior.active = false; }
    const key = reviewStoreKey(item.sessionId);
    const call = reviewCallId(item);
    if (!call) {
      // 无法确认请求身份的审核卡不恢复，也不保留旧意见。
      store.put({ host: host, session: key, text: '', caret: 0, needsAttachments: false });
      return;
    }
    const version: string = reviewVersion(this.questions[0].detail);
    const kept: string = prior !== undefined && prior.call === call && prior.version === version ? prior.text : '';
    const memo: ReviewMemo = { owner: owner, call: call, version: version, text: kept, active: true };
    notes.push(memo);
    if (notes.length > 16) { notes.shift(); }
    reviewMemos.set(store, notes);
    this.custom = kept;
    this.saveProgress = (value: string): void => {
      if (!memo.active) { return; }
      const text: string = value.length <= REVIEW_TEXT_MAX && !needsMask(value) ? value : '';
      memo.text = text;
      store.put({ host: host, session: key, text: storedReviewText(call, version, text), caret: 0, needsAttachments: false });
    };
    const load = (): void => {
      if (!memo.active || this.changed || this.submitting) { return; }
      const value = store.read(host, key);
      const persisted: string = restoredReviewText(value?.text, call, version);
      if (persisted.length === 0) {
        if (value !== undefined) {
          // 旧意见属于别的请求、旧版本或已处理：清掉，避免下次改回时被找回。
          store.put({ host: host, session: key, text: '', caret: 0, needsAttachments: false });
        }
        return;
      }
      if (persisted === memo.text) { return; }
      memo.text = persisted;
      if (this.custom.length === 0) { this.custom = persisted; }
    };
    if (opening) { opening.then(load).catch((_err: Object): void => {}); }
    else { load(); }
  }

  private loadProgress(text: string): void {
    if (this.withdrawalDone) { return; }
    try {
      const data: QuestionProgress = JSON.parse(text);
      if (!data || !Number.isInteger(data.index) || data.index < 0 || data.index >= this.questions.length ||
        typeof data.wait !== 'boolean' || !Array.isArray(data.ids) || data.ids.length !== this.questions.length ||
        !Array.isArray(data.answers) || data.answers.length !== this.questions.length || needsMask(text)) { return; }
      const checked: SavedQuestion[] = [];
      for (let i = 0; i < this.questions.length; i++) {
        const q = this.questions[i];
        const a = data.answers[i];
        if (data.ids[i] !== q.id || !a || a.remember !== false || typeof a.skipped !== 'boolean' ||
          typeof a.custom !== 'string' || (!q.allowFreeText && a.custom.length > 0) || !Array.isArray(a.selected) ||
          a.selected.length > q.choices.length || (!q.multiSelect && (a.selected.length > 1 ||
            (a.selected.length > 0 && !!a.custom.trim()))) ||
          (a.skipped && (a.selected.length > 0 || a.custom.length > 0))) { return; }
        const selected: string[] = [];
        for (const id of a.selected) {
          if (typeof id !== 'string' || selected.includes(id) ||
            !q.choices.some((option: PendingChoice): boolean => option.id === id)) { return; }
          selected.push(id);
        }
        checked.push({ selected: selected, custom: a.custom, skipped: a.skipped, remember: false });
      }
      this.saved = checked;
      this.picked = [];
      for (let i = 0; i < checked.length; i++) {
        const defaults: string[] = initialAnswer(this.questions[i]).selected;
        const explicit: string[] = [];
        for (const id of checked[i].selected) {
          if (defaults.indexOf(id) < 0) { explicit.push(id); }
        }
        this.picked.push(explicit);
      }
      this.takingTime = data.wait;
      this.restore(data.index);
      if (data.wait) { this.resumedWait?.(); }
    } catch (_err) { /* Invalid or expired drafts are never submitted. */ }
  }

  checkpoint(): void {
    if (this.withdrawalDone) { return; }
    this.changed = true;
    if (!this.saveProgress || this.submitting) { return; }
    if (this.questions.length === 1 && this.questions[0].planReview) {
      this.saveProgress(this.custom);
      return;
    }
    this.store();
    const progress: QuestionProgress = {
      index: this.index, wait: this.takingTime, answers: this.saved,
      ids: this.questions.map((q: PendingQuestion): string => q.id)
    };
    const text = JSON.stringify(progress);
    this.saveProgress(text.length > 65536 || needsMask(text) ? '' : text);
  }

  revisit(index: number): void {
    if (this.withdrawalDone || this.submitting || index < 0 || index >= this.index || !Number.isInteger(index)) { return; }
    this.store();
    this.restore(index);
    this.checkpoint();
  }

  preview(index: number): string {
    const answer = this.saved[index];
    if (!answer || answer.skipped) { return ''; }
    const labels = answer.selected.map((id: string): string =>
      this.questions[index].choices.find((option: PendingChoice): boolean => option.id === id)?.label ?? id);
    if (answer.custom.trim()) { labels.push(answer.custom.trim()); }
    return labels.join(' · ');
  }

  initialize(questions: PendingQuestion[]): void {
    this.questions = questions;
    this.saved = questions.map((question: PendingQuestion): SavedQuestion => initialAnswer(question));
    this.picked = questions.map((): string[] => []);
    if (questions.length > 0) {
      this.restore(0);
    }
  }

  private restore(index: number): void {
    this.index = index;
    this.selected = this.saved[index].selected.slice();
    this.custom = this.saved[index].custom;
    this.skipped = this.saved[index].skipped;
    this.remember = this.saved[index].remember && rememberPairReady(this.questions[index]);
    this.failed = false;
  }

  private store(): void {
    this.saved[this.index] = {
      selected: this.selected.slice(), custom: this.custom, skipped: this.skipped, remember: this.remember
    };
  }

  current(): PendingQuestion {
    return this.questions[this.index];
  }

  private selectionValid(): boolean {
    if (!this.questions.length) { return false; }
    const question: PendingQuestion = this.current();
    if (!legalApproval(question)) { return true; }
    if (this.skipped || this.custom.trim().length > 0) { return false; }
    if (this.selected.length !== 1) { return false; }
    if (this.remember && !rememberPairReady(question)) { return false; }
    return approvalLabelAllowed(question, this.selected[0], this.remember);
  }

  toggle(id: string): void {
    if (this.withdrawalDone || this.submitting) { return; }
    const question: PendingQuestion = this.current();
    if (!question.choices.some((choice: PendingChoice): boolean => choice.id === id)) { return; }
    if (!approvalLabelAllowed(question, id, this.remember)) { return; }
    this.skipped = false;
    this.failed = false;
    if (!question.multiSelect) { this.custom = ''; }
    const wasSelected: boolean = this.selected.indexOf(id) >= 0;
    if (wasSelected) {
      this.selected = this.selected.filter((other: string): boolean => other !== id);
    } else {
      this.selected = question.multiSelect ? this.selected.concat([id]) : [id];
    }
    const chosen: string[] = this.picked[this.index] ?? [];
    if (question.multiSelect) {
      if (wasSelected) {
        this.picked[this.index] = chosen.filter((other: string): boolean => other !== id);
      } else if (chosen.indexOf(id) < 0) {
        this.picked[this.index] = chosen.concat([id]);
      }
    } else {
      this.picked[this.index] = wasSelected ? [] : [id];
    }
    this.checkpoint();
  }

  edit(text: string): void {
    const question: PendingQuestion = this.current();
    if (this.withdrawalDone || this.submitting || !question.allowFreeText || this.custom === text) { return; }
    this.custom = text;
    this.skipped = false;
    this.failed = false;
    if (!question.multiSelect && text.trim().length > 0) {
      // 单选的补充文字是自定义答复。计划审核时填写文字代表要求修改。
      this.selected = [];
      this.picked[this.index] = [];
    }
    this.checkpoint();
  }

  setRemember(on: boolean): void {
    if (this.withdrawalDone || this.submitting || !this.questions.length) { return; }
    const question: PendingQuestion = this.current();
    if (!rememberPairReady(question) || this.remember === on) { return; }
    this.remember = on;
    this.selected = [];
    this.custom = '';
    this.skipped = false;
    this.failed = false;
    this.picked[this.index] = [];
    this.store();
  }

  previous(): void {
    if (this.index === 0 || this.submitting) { return; }
    this.revisit(this.index - 1);
  }

  canSubmit(): boolean {
    return !this.submitting && (this.selected.length > 0 || this.custom.trim().length > 0 || this.skipped)
      && this.selectionValid();
  }

  async submit(send: (answers: AskUserQuestionAnswerItem[]) => Promise<boolean>, skip: boolean = false): Promise<void> {
    if (this.withdrawalDone || this.concluded || this.submitting || !this.questions.length) { return; }
    if (skip) {
      if (!this.current().canSkip || this.current().planReview) { return; }
      this.skipped = true;
      this.selected = [];
      this.custom = '';
      this.picked[this.index] = [];
    }
    if (!this.canSubmit()) { return; }
    this.store();
    if (this.index + 1 < this.questions.length) {
      this.restore(this.index + 1);
      this.checkpoint();
      return;
    }
    const answers: AskUserQuestionAnswerItem[] = [];
    for (let i = 0; i < this.questions.length; i++) {
      const question: PendingQuestion = this.questions[i];
      const saved: SavedQuestion = this.saved[i];
      const custom: string = saved.custom.trim();
      if (legalApproval(question) && !savedApprovalValid(question, saved)) {
        this.restore(i);
        return;
      }
      if (!saved.skipped && !custom && !saved.selected.length) {
        this.restore(i);
        return;
      }
      const item: AskUserQuestionAnswerItem = { id: question.id, selected: saved.selected.slice() };
      if (custom) { item.custom = custom; }
      answers.push(item);
    }
    this.checkpoint();
    this.submitting = true;
    this.failed = false;
    try {
      if (await send(answers)) {
        this.concluded = true;
        this.saveProgress?.('');
        return;
      }
    } catch (err) { /* 保留全部题目的原始草稿。 */ }
    this.failed = true;
    this.submitting = false;
  }

  async cancel(discard: () => Promise<boolean>): Promise<void> {
    if (this.withdrawalDone || this.concluded || this.submitting) { return; }
    this.submitting = true;
    try {
      if (await discard()) {
        this.concluded = true;
        this.saveProgress?.('');
        return;
      }
    } catch (err) { /* 确认失败时保留原卡片。 */ }
    this.failed = true;
    this.submitting = false;
  }

  answersWithdrawable(sessionId: string, callId: string): boolean {
    if (this.withdrawalDone || this.concluded || this.submitting || this.submissionKey.length === 0) { return false; }
    if (this.submissionKey !== JSON.stringify([sessionId, callId])) { return false; }
    if (!this.questions.length) { return false; }
    for (let i = 0; i < this.questions.length; i++) {
      if (!normalSkippableQuestion(this.questions[i])) { return false; }
    }
    return true;
  }

  withdrawnText(): string {
    if (this.withdrawalDone || this.concluded || this.submitting || !this.questions.length) { return ''; }
    const blocks: string[] = [];
    let total: number = 0;
    for (let i = 0; i < this.questions.length; i++) {
      const question: PendingQuestion = this.questions[i];
      if (!normalSkippableQuestion(question)) { return ''; }
      let selected: string[] = [];
      let custom: string = '';
      let skipped: boolean = false;
      let explicit: string[] = [];
      if (i === this.index) {
        selected = this.selected.slice();
        custom = this.custom;
        skipped = this.skipped;
        explicit = (this.picked[i] ?? []).slice();
      } else {
        const saved: SavedQuestion | undefined = this.saved[i];
        if (saved === undefined) { continue; }
        selected = saved.selected.slice();
        custom = saved.custom;
        skipped = saved.skipped;
        explicit = (this.picked[i] ?? []).slice();
      }
      const defaults: string[] = initialAnswer(question).selected;
      if (i >= this.index) {
        const changed: boolean = custom.trim().length > 0 || explicit.length > 0 ||
          selected.length !== defaults.length ||
          selected.some((id: string): boolean => defaults.indexOf(id) < 0);
        if (!changed) { continue; }
      }
      if (skipped) { continue; }
      const customText: string = custom.trim();
      const values: string[] = [];
      const chosen: string[] = customText.length > 0 && !question.multiSelect ? [] : selected;
      for (let j = 0; j < chosen.length; j++) {
        const id: string = chosen[j];
        if (defaults.indexOf(id) >= 0 && explicit.indexOf(id) < 0) { continue; }
        const label: string = answerChoiceLabel(question, id);
        if (label.length > 0) { values.push(label); }
      }
      if (customText.length > 0) { values.push(customText); }
      if (values.length === 0) { continue; }
      const title: string = (question.title ?? '').trim();
      if (title.length === 0) { continue; }
      const answer: string = values.join(', ');
      const block: string = '- ' + title + '\n  ' + answer;
      if (title.length > WITHDRAWN_MAX_CHARS || answer.length > WITHDRAWN_MAX_CHARS ||
        block.length > WITHDRAWN_MAX_CHARS || needsMask(title) || needsMask(answer)) { continue; }
      const separator: number = blocks.length > 0 ? 2 : 0;
      if (total + separator + block.length > WITHDRAWN_MAX_CHARS) { continue; }
      blocks.push(block);
      total += separator + block.length;
    }
    const text: string = blocks.join('\n\n');
    if (text.length === 0 || needsMask(text)) { return ''; }
    return text;
  }

  finishWithdrawal(): void {
    if (this.withdrawalDone) { return; }
    this.withdrawalDone = true;
    const clear: ((text: string) => void) | undefined = this.saveProgress;
    this.saveProgress = undefined;
    if (clear !== undefined) { clear(''); }
  }
}

// 异步请求的对象身份决定草稿归属，同名题目和不同主机之间不复用。
const questionDrafts: WeakMap<PendingItem, MobileQuestionDraft> = new WeakMap<PendingItem, MobileQuestionDraft>();

export function questionDraftFor(item: PendingItem): MobileQuestionDraft {
  const cached: MobileQuestionDraft | undefined = questionDrafts.get(item);
  if (cached !== undefined) { return cached; }
  const draft: MobileQuestionDraft = new MobileQuestionDraft();
  const fallback: PendingQuestion = {
    id: item.id.substring(item.id.indexOf('#') + 1), title: item.title, header: '', detail: item.detail,
    choices: item.choices, multiSelect: item.multiSelect, allowFreeText: item.allowFreeText,
    planReview: item.id.endsWith('#plan-review'), approveLabel: 'Approve', canSkip: false
  };
  draft.initialize(item.questions && item.questions.length > 0 ? item.questions : [fallback]);
  questionDrafts.set(item, draft);
  return draft;
}

export function withdrawnDraftFor(item: PendingItem): MobileQuestionDraft | undefined {
  if (!item || typeof item.sessionId !== 'string' || item.sessionId.length === 0 ||
    (!item.questionCallId?.trim() && !legacyQuestions.has(item))) { return undefined; }
  const cached: MobileQuestionDraft | undefined = questionDrafts.get(item);
  if (cached === undefined || !cached.answersWithdrawable(item.sessionId, item.questionCallId ?? '')) {
    return undefined;
  }
  return cached;
}

@Component
export struct MobileQuestionCard {
  @State draft: MobileQuestionDraft = new MobileQuestionDraft();
  @Prop @Watch('onWaitVisibilityChanged') waitVisible: boolean = false;
  @State private waitState: string = '';
  @State private waitSeconds: number = 0;
  watchWait: (update: (state: string, seconds: number) => void) => QuestionWait | undefined =
    (): QuestionWait | undefined => undefined;
  private wait: QuestionWait | undefined = undefined;
  @Prop canCancel: boolean = false;
  @Prop canDiscuss: boolean = false;
  discussionGoal: () => string | undefined = (): string | undefined => undefined;
  pauseForDiscussion: (key: string) => Promise<boolean> = (_key: string): Promise<boolean> => Promise.resolve(false);
  reviewScroller: Scroller = new Scroller();
  @Prop planHeaderProvided: boolean = false;
  reviewFocus: (focused: boolean) => void = (_focused: boolean): void => {};
  reviewGrew: () => void = (): void => {};
  reviewViewport: (height: number) => void = (_height: number): void => {};
  reviewMeasured: (height: number) => void = (_height: number): void => {};
  @Prop bodySize: number = 15;
  @Prop codeSize: number = 13;
  @Prop bodyFamily: string = '';
  @Prop codeFamily: string = 'monospace';
  sendAnswer: (answers: AskUserQuestionAnswerItem[]) => Promise<boolean> =
    (_answers: AskUserQuestionAnswerItem[]): Promise<boolean> => Promise.resolve(false);
  cancelGroup: () => Promise<boolean> = (): Promise<boolean> => Promise.resolve(false);
  private active: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    this.draft.resumedWait = (): void => { this.wait?.takeTime(); };
    this.onWaitVisibilityChanged();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.draft.resumedWait = undefined;
    this.wait?.dispose();
    this.wait = undefined;
  }

  private onWaitVisibilityChanged(): void {
    this.wait?.dispose();
    this.wait = undefined;
    this.waitState = '';
    this.waitSeconds = 0;
    if (!this.active || !this.waitVisible) { return; }
    this.wait = this.watchWait((state: string, seconds: number): void => {
      if (!this.active || !this.waitVisible) { return; }
      this.waitState = state;
      this.waitSeconds = seconds;
    });
    if (this.draft.takingTime) { this.wait?.takeTime(); }
  }

  private takeTime(): void {
    if (this.wait === undefined) { return; }
    if (!this.draft.takingTime) {
      this.draft.takingTime = true;
      this.draft.checkpoint();
    }
    this.wait.takeTime();
  }

  private confirmDiscuss(): void {
    const current = this.draft;
    if (!this.active || !this.canDiscuss || current.submitting || !current.current().planReview ||
      current.custom.trim() || current.selected.length > 0) { return; }
    const goal = this.discussionGoal();
    if (goal === undefined) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_plan_state_changed') });
      return;
    }
    this.getUIContext().showAlertDialog({
      title: goal ? $r('app.string.mobile_plan_pause_title') : $r('app.string.mobile_plan_end'),
      message: goal ? $r('app.string.mobile_plan_pause_hint') : $r('app.string.mobile_plan_end_hint'),
      primaryButton: { value: $r('app.string.mobile_plan_stay'), action: (): void => {} },
      secondaryButton: {
        value: goal ? $r('app.string.mobile_plan_pause_action') : $r('app.string.mobile_plan_discuss'),
        action: (): void => {
          if (this.active && this.canDiscuss && current === this.draft && !current.submitting &&
            current.current().planReview && !current.custom.trim() && !current.selected.length) {
            if (this.discussionGoal() !== goal) {
              this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_plan_state_changed') });
              return;
            }
            if (goal) {
              current.cancel((): Promise<boolean> => this.pauseForDiscussion(goal));
            } else {
              current.cancel(this.cancelGroup);
            }
          }
        }
      }
    });
  }

  private confirmDiscard(): void {
    if (!this.canCancel || this.draft.submitting) { return; }
    const current: MobileQuestionDraft = this.draft;
    this.getUIContext().showAlertDialog({
      title: $r('app.string.mobile_questions_discard'),
      message: $r('app.string.mobile_questions_discard_message'),
      primaryButton: { value: $r('app.string.mobile_questions_keep'), action: (): void => {} },
      secondaryButton: {
        value: $r('app.string.mobile_questions_cancel'),
        fontColor: Light.DANGER,
        action: (): void => {
          if (this.active && this.canCancel && current === this.draft) {
            this.draft.cancel(this.cancelGroup);
          }
        }
      }
    });
  }

  private choiceTitle(choice: PendingChoice): ResourceStr {
    const current: PendingQuestion = this.draft.current();
    if (current.planReview) {
      if (choice.label === current.approveLabel) { return $r('app.string.mobile_plan_approve'); }
      if (choice.label === 'Keep planning') { return $r('app.string.mobile_plan_keep'); }
      return choice.label;
    }
    return labelWithoutBadge(choice.label);
  }

  private approvalKind(): string {
    const question: PendingQuestion = this.draft.current();
    return legalApproval(question) ? (question.approvalKind ?? '') : '';
  }

  private approvalSubjectName(): string {
    const question: PendingQuestion = this.draft.current();
    if (!legalApproval(question)) { return ''; }
    return (question.subjectName ?? '').trim();
  }

  private approvalSubjectIcon(): string {
    const question: PendingQuestion = this.draft.current();
    if (!legalApproval(question)) { return ''; }
    return subjectIconUri(question.subjectIcon);
  }

  private subjectInitial(): string {
    const name: string = this.approvalSubjectName();
    return name.length > 0 ? name.substring(0, 1) : '?';
  }

  private typeInHeader(): boolean {
    const question = this.draft.current();
    if (question.planReview || legalApproval(question) || !question.choices.length) { return false; }
    const header = (question.header ?? '').trim();
    return !header || header === question.title.trim();
  }

  private questionType(): Resource {
    return this.draft.skipped ? $r('app.string.mobile_questions_skipped')
      : this.draft.current().multiSelect ? $r('app.string.mobile_question_multi') : $r('app.string.mobile_question_single');
  }

  private questionTitle(): ResourceStr {
    const question: PendingQuestion = this.draft.current();
    if (!legalApproval(question)) { return question.title; }
    const shown: string = (question.displayQuestion ?? '').trim();
    if (shown.length > 0) { return shown; }
    return this.approvalKind() === 'cua-system-input'
      ? $r('app.string.mobile_approval_input_question') : $r('app.string.mobile_approval_app_question');
  }

  private approvalDetailText(): ResourceStr {
    const question: PendingQuestion = this.draft.current();
    const shown: string = (question.displayDetail ?? '').trim();
    if (shown.length > 0) { return shown; }
    if (this.approvalKind() === 'cua-system-input') { return $r('app.string.mobile_approval_input_detail'); }
    return rememberPairReady(question) ? $r('app.string.mobile_approval_app_detail')
      : $r('app.string.mobile_approval_app_session_detail');
  }

  private approvalAllowLabel(): string {
    const question: PendingQuestion = this.draft.current();
    if (this.draft.remember && rememberPairReady(question)) { return question.rememberApprove ?? ''; }
    return question.approveLabel ?? '';
  }

  private approvalRejectLabel(): string {
    const question: PendingQuestion = this.draft.current();
    if (this.draft.remember && rememberPairReady(question)) { return question.rememberReject ?? ''; }
    return question.rejectLabel ?? '';
  }

  private approvalAllowText(): ResourceStr {
    if (this.draft.remember && rememberPairReady(this.draft.current())) {
      return $r('app.string.mobile_approval_remember_allow');
    }
    const shown: string = (this.draft.current().displayApprove ?? '').trim();
    if (shown.length > 0) { return shown; }
    return $r('app.string.mobile_approval_allow_session');
  }

  private approvalRejectText(): ResourceStr {
    if (this.draft.remember && rememberPairReady(this.draft.current())) {
      return $r('app.string.mobile_approval_remember_reject');
    }
    return $r('app.string.mobile_approval_reject');
  }

  private approvalAllowDetail(): ResourceStr {
    const question: PendingQuestion = this.draft.current();
    if (this.draft.remember && rememberPairReady(question)) {
      return $r('app.string.mobile_approval_remember_allow_detail');
    }
    return this.approvalKind() === 'cua-system-input'
      ? $r('app.string.mobile_approval_allow_detail_input') : $r('app.string.mobile_approval_allow_detail_app');
  }

  private approvalRejectDetail(): ResourceStr {
    const question: PendingQuestion = this.draft.current();
    if (this.draft.remember && rememberPairReady(question)) {
      return $r('app.string.mobile_approval_remember_reject_detail');
    }
    return this.approvalKind() === 'cua-system-input'
      ? $r('app.string.mobile_approval_reject_detail_input') : $r('app.string.mobile_approval_reject_detail_app');
  }

  private rememberLabel(): ResourceStr {
    return this.approvalSubjectName().length > 0
      ? $r('app.string.mobile_approval_remember_app') : $r('app.string.mobile_approval_remember');
  }

  private rememberHintText(): ResourceStr {
    const question: PendingQuestion = this.draft.current();
    if (this.draft.selected.length === 1) {
      const selected: string = this.draft.selected[0];
      if (selected === (question.rememberApprove ?? '')) {
        return $r('app.string.mobile_approval_remember_allow_hint');
      }
      if (selected === (question.rememberReject ?? '')) {
        return $r('app.string.mobile_approval_remember_reject_hint');
      }
    }
    return $r('app.string.mobile_approval_remember_choose');
  }

  private rememberHintColor(): string {
    const question: PendingQuestion = this.draft.current();
    if (this.draft.selected.length === 1) {
      if (this.draft.selected[0] === (question.rememberApprove ?? '')) { return Light.ACCENT; }
      if (this.draft.selected[0] === (question.rememberReject ?? '')) { return Light.DANGER; }
    }
    return Light.TEXT_SECONDARY;
  }

  private riskVisible(): boolean {
    return legalApproval(this.draft.current()) && this.approvalKind() === 'cua-app-access';
  }

  @Builder
  ApprovalSubjectBlock() {
    Row({ space: 12 }) {
      if (this.approvalSubjectIcon().length > 0) {
        Image(this.approvalSubjectIcon())
          .width(44)
          .height(44)
          .objectFit(ImageFit.Contain)
          .borderRadius(11)
          .backgroundColor(Light.SURFACE_ALT)
      } else {
        Column() {
          Text(this.subjectInitial())
            .fontSize(18)
            .fontWeight(600)
            .fontColor(Light.ACCENT)
        }
        .width(44)
        .height(44)
        .borderRadius(11)
        .backgroundColor(Light.ACCENT_SOFT)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
      }
      Column({ space: 2 }) {
        Text($r('app.string.mobile_approval_subject_label'))
          .fontSize(11)
          .fontColor(Light.TEXT_SECONDARY)
        Text(this.approvalSubjectName())
          .fontSize(16)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.TEXT)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
    }
    .width('100%')
    .padding(10)
    .borderRadius(16)
    .backgroundColor(Light.PRESS_BG)
    .accessibilityGroup(true)
  }

  @Builder
  ApprovalWarningBlock() {
    Column({ space: 6 }) {
      Row({ space: 6 }) {
        SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
          .fontSize(15)
          .fontColor([Light.WARNING])
        Text($r('app.string.mobile_approval_risk_label'))
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.WARNING)
        Text($r('app.string.mobile_approval_risk_title'))
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.TEXT)
          .layoutWeight(1)
      }
      .width('100%')
      Text($r('app.string.mobile_approval_risk_notice'))
        .fontSize(12)
        .lineHeight(18)
        .fontColor(Light.TEXT_SECONDARY)
        .width('100%')
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(12)
    .borderRadius(14)
    .backgroundColor(Light.WARNING_SOFT)
    .border({ width: 0.5, color: Light.WARNING_BORDER })
  }

  @Builder
  ApprovalOption(label: string, title: ResourceStr, detail: ResourceStr, danger: boolean) {
    Row({ space: 10 }) {
      Column({ space: 4 }) {
        Text(title)
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.TEXT)
          .width('100%')
        Text(detail)
          .fontSize(12)
          .lineHeight(17)
          .fontColor(Light.TEXT_SECONDARY)
          .width('100%')
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
      if (this.draft.selected.indexOf(label) >= 0) {
        SymbolGlyph($r('sys.symbol.checkmark_circle'))
          .fontSize(20)
          .fontColor([danger ? Light.DANGER : Light.ACCENT])
      } else {
        Column()
          .width(18)
          .height(18)
          .borderRadius(9)
          .border({ width: 1, color: Light.CONTROL_BORDER })
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 52 })
    .padding({ left: 13, right: 12, top: 10, bottom: 10 })
    .borderRadius(14)
    .backgroundColor(this.draft.selected.indexOf(label) >= 0
      ? (danger ? Light.DANGER_SOFT : Light.ACCENT_SOFT) : Light.PRESS_BG)
    .accessibilityGroup(true)
    .accessibilitySelected(this.draft.selected.indexOf(label) >= 0)
    .enabled(!this.draft.submitting)
    .stateStyles({ pressed: { .opacity(0.76) } })
    .onClick((): void => {
      this.takeTime();
      this.draft.toggle(label);
    })
  }

  @Builder
  Choice(choice: PendingChoice) {
    Row({ space: 10 }) {
      Column({ space: 4 }) {
        Row({ space: 6 }) {
          Text(this.choiceTitle(choice))
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(Light.TEXT)
            .layoutWeight(1)
          if (!this.draft.current().planReview && recommended(choice.label)) {
            Text($r('app.string.mobile_questions_recommended'))
              .fontSize(11)
              .fontColor(Light.ACCENT)
          }
        }
        .width('100%')
        if (choice.detail.length > 0 || this.draft.current().planReview) {
          Text(this.draft.current().planReview && choice.label === this.draft.current().approveLabel
            ? $r('app.string.mobile_plan_approve_detail') : this.draft.current().planReview && choice.label === 'Keep planning'
            ? (this.draft.custom.trim().length > 0 ? $r('app.string.mobile_plan_keep_detail')
              : $r('app.string.mobile_plan_keep_empty_detail')) : choice.detail)
            .fontSize(12)
            .lineHeight(17)
            .fontColor(Light.TEXT_SECONDARY)
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
      if (this.draft.selected.indexOf(choice.id) >= 0) {
        SymbolGlyph($r('sys.symbol.checkmark_circle'))
          .fontSize(20)
          .fontColor([Light.ACCENT])
      } else {
        Column()
          .width(18)
          .height(18)
          .borderRadius(this.draft.current().multiSelect ? 5 : 9)
          .border({ width: 1, color: Light.CONTROL_BORDER })
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 48 })
    .padding({ left: 13, right: 12, top: 10, bottom: 10 })
    .borderRadius(14)
    .backgroundColor(this.draft.selected.indexOf(choice.id) >= 0 ? Light.ACCENT_SOFT : Light.PRESS_BG)
    .accessibilityGroup(true)
    .accessibilitySelected(this.draft.selected.indexOf(choice.id) >= 0)
    .enabled(!this.draft.submitting)
    .stateStyles({ pressed: { .opacity(0.76) } })
    .onClick((): void => {
      this.takeTime();
      this.draft.toggle(choice.id);
    })
  }

  @Builder
  QuestionContent() {
    Column({ space: 8 }) {
      if (legalApproval(this.draft.current())) {
        Text(this.approvalDetailText())
          .fontSize(14)
          .lineHeight(21)
          .fontColor(Light.TEXT_SECONDARY)
          .width('100%')
        if (rememberPairReady(this.draft.current())) {
          Row({ space: 10 }) {
            Text(this.rememberLabel())
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(Light.TEXT)
              .layoutWeight(1)
            Toggle({ type: ToggleType.Switch, isOn: this.draft.remember })
              .selectedColor(Light.ACCENT)
              .enabled(!this.draft.submitting)
              .onChange((isOn: boolean): void => {
                this.takeTime();
                this.draft.setRemember(isOn);
              })
          }
          .width('100%')
          .constraintSize({ minHeight: 46 })
          .padding({ left: 13, right: 10, top: 6, bottom: 6 })
          .borderRadius(14)
          .backgroundColor(Light.PRESS_BG)
          .accessibilityGroup(true)
          if (this.draft.remember) {
            Text(this.rememberHintText())
              .fontSize(12)
              .lineHeight(17)
              .fontColor(this.rememberHintColor())
              .width('100%')
              .padding({ left: 2, right: 2 })
          }
        }
        this.ApprovalOption(this.approvalAllowLabel(), this.approvalAllowText(), this.approvalAllowDetail(), false)
        this.ApprovalOption(this.approvalRejectLabel(), this.approvalRejectText(), this.approvalRejectDetail(), true)
      } else {
        if (this.draft.current().detail.length > 0) {
          MarkdownView({
            text: this.draft.current().detail,
            textColor: Light.TEXT,
            secondaryColor: Light.TEXT_SECONDARY,
            accentColor: Light.ACCENT,
            codeBackground: Light.SURFACE_ALT,
            dividerColor: Light.DIVIDER,
            bodyFamily: this.bodyFamily,
            codeFamily: this.codeFamily,
            bodySize: this.bodySize,
            codeSize: this.codeSize
          })
        }
        ForEach(this.draft.current().choices, (choice: PendingChoice) => {
          this.Choice(choice)
        }, (choice: PendingChoice, i: number) => this.draft.current().id + ':' + i + ':' + choice.id)
        if (this.draft.current().allowFreeText) {
          TextArea({
            text: this.draft.custom,
            placeholder: this.draft.current().planReview ? $r('app.string.mobile_plan_feedback')
              : this.draft.current().choices.length > 0 && this.draft.current().multiSelect
                ? $r('app.string.mobile_question_extra') : $r('app.string.mobile_question_input')
          })
            .width('100%')
            .constraintSize({ minHeight: 50, maxHeight: 144 })
            .fontSize(14)
            .fontColor(Light.TEXT)
            .placeholderColor(Light.TEXT_TERTIARY)
            .backgroundColor(Light.FIELD_BG)
            .borderRadius(14)
            .enabled(!this.draft.submitting)
            .onFocus((): void => { this.wait?.focus(true); this.reviewFocus(true); })
            .onBlur((): void => { this.wait?.focus(false); this.reviewFocus(false); })
            .onAreaChange((previous: Area, current: Area): void => {
              if (Number(current.height) > Number(previous.height)) { this.reviewGrew(); }
            })
            .onChange((text: string): void => {
              if (text !== this.draft.custom) { this.takeTime(); }
              this.draft.edit(text);
            })
        }
      }
    }.width('100%')
  }

  @Builder
  QuestionActions() {
    Column({ space: 8 }) {
      if (this.draft.failed) {
        Text($r('app.string.mobile_question_failed'))
          .fontSize(12)
          .fontColor(Light.DANGER)
      }
      MobileSheetActions({ actionHeight: 44 }) {
        Row({ space: 6 }) {
          if (this.draft.questions.length > 1 && this.draft.index > 0) {
            Button() {
              Text($r('app.string.mobile_questions_previous'))
                .fontSize(14)
                .fontWeight(600)
                .fontColor(isNativeDark() ? Light.TEXT : '#1F2937')
            }
            .height(44)
            .padding({ left: 16, right: 16 })
            .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
            .systemMaterial(actionButtonMaterial(neutralTint()))
            .enabled(!this.draft.submitting)
            .onClick((): void => { this.takeTime(); this.draft.previous(); })
          }
          if (this.canDiscuss && this.draft.current().planReview && !this.draft.custom.trim() && !this.draft.selected.length) {
            Button($r('app.string.mobile_plan_discuss')).layoutWeight(1).height(44).fontSize(14).padding(0)
              .fontColor(neutralText())
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .enabled(!this.draft.submitting)
              .onClick((): void => { this.confirmDiscuss(); })
          }
          if (this.draft.current().canSkip && !this.draft.current().planReview) {
            Button(this.draft.questions.length > 1 && this.draft.index + 1 === this.draft.questions.length
              ? $r('app.string.mobile_questions_skip_submit') : $r('app.string.mobile_questions_skip'))
              .padding({ left: 12, right: 12 })
              .constraintSize({ minHeight: 44 })
              .fontSize(14)
              .fontColor(Light.TEXT_SECONDARY)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .enabled(!this.draft.submitting)
              .onClick((): void => { this.takeTime(); this.draft.submit(this.sendAnswer, true); })
          }
          // A material button can retain its disabled label opacity after text input.
          if (this.draft.canSubmit()) {
            Button(this.draft.index + 1 < this.draft.questions.length ? $r('app.string.mobile_questions_next')
              : this.draft.current().planReview && this.draft.custom.trim().length > 0 ? $r('app.string.mobile_plan_send_feedback')
              : this.draft.current().planReview ? (this.draft.selected[0] === this.draft.current().approveLabel
                ? $r('app.string.mobile_plan_execute') : this.draft.selected[0] === 'Keep planning' && !this.draft.custom.trim()
                  ? $r('app.string.mobile_plan_keep_empty') : $r('app.string.mobile_plan_keep'))
              : $r('app.string.mobile_question_submit'))
              .fontSize(14).fontWeight(600).fontColor(Color.White)
              .height(44).layoutWeight(1).padding(0)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint()))
              .onClick((): void => { this.takeTime(); this.draft.submit(this.sendAnswer); })
          } else {
            Button(this.draft.submitting ? $r('app.string.mobile_question_sending')
              : this.draft.index + 1 < this.draft.questions.length ? $r('app.string.mobile_questions_next')
              : $r('app.string.mobile_question_submit'))
              .fontSize(14).fontWeight(600).fontColor(neutralText())
              .height(44).layoutWeight(1).padding(0)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .enabled(false)
          }
        }
        .width('100%')
      }
    }
    .width('100%')
  }

  @Builder
  WaitStatus() {
    Row({ space: 8 }) {
      if (this.waitState === 'counting' || this.waitState === 'focused') {
        Text(this.waitState === 'focused' ? $r('app.string.mobile_question_paused', this.waitSeconds)
          : $r('app.string.mobile_question_countdown', this.waitSeconds))
          .fontSize(13)
          .fontColor(Light.TEXT_SECONDARY)
          .layoutWeight(1)
        Button($r('app.string.mobile_question_take_time'))
          .constraintSize({ minHeight: 44 })
          .fontSize(14)
          .fontColor(Light.ACCENT)
          .backgroundColor(Light.PRESS_BG)
          .onClick((): void => { this.takeTime(); })
      } else if (this.waitState === 'rejecting') {
        Text($r('app.string.mobile_question_auto_reject', this.waitSeconds))
          .fontSize(13)
          .fontColor(Light.WARNING)
      } else {
        Text(this.waitState === 'expired' ? $r('app.string.mobile_question_expiring')
          : this.waitState === 'held' ? $r('app.string.mobile_question_held') : $r('app.string.mobile_question_waiting'))
          .fontSize(13)
          .fontColor(Light.TEXT_SECONDARY)
      }
    }
    .width('100%')
  }

  @Builder
  PreviousAnswers() {
    Scroll() {
      Row({ space: 6 }) {
        ForEach(this.draft.questions.slice(0, this.draft.index), (question: PendingQuestion, i: number) => {
          Button() {
            Row({ space: 6 }) {
              Text(String(i + 1))
                .fontSize(12).fontWeight(FontWeight.Medium).fontColor(Light.ACCENT)
              Text(this.draft.preview(i) ? maskedDisplay(this.draft.preview(i)) : $r('app.string.mobile_questions_skipped'))
                .fontSize(13).fontColor(Light.TEXT_SECONDARY)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: 145 })
              SymbolGlyph($r('sys.symbol.square_and_pencil')).fontSize(12).fontColor([Light.TEXT_SECONDARY])
            }
          }
          .height(34).padding({ left: 12, right: 12 })
          .backgroundColor(Light.FIELD_BG)
          .enabled(!this.draft.submitting)
          .onClick((): void => { this.takeTime(); this.draft.revisit(i); })
        }, (question: PendingQuestion, i: number): string => question.id + ':' + i)
      }
    }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%').align(Alignment.Start)
  }

  @Builder
  QuestionBody() {
    Column({ space: 9 }) {
      Row({ space: 8 }) {
        SymbolGlyph(legalApproval(this.draft.current()) ? $r('sys.symbol.exclamationmark_circle')
          : $r('sys.symbol.questionmark_circle'))
          .fontSize(18)
          .fontColor([legalApproval(this.draft.current()) ? Light.WARNING : Light.ACCENT])
        Text(this.draft.current().planReview ? $r('app.string.mobile_plan_review')
          : legalApproval(this.draft.current()) ? $r('app.string.mobile_approval_hint')
          : this.typeInHeader() ? this.questionType()
          : this.draft.current().header || $r('app.string.mobile_questions_title'))
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(legalApproval(this.draft.current()) ? Light.WARNING : Light.ACCENT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (this.draft.questions.length > 1) {
          Text((this.draft.index + 1) + ' / ' + this.draft.questions.length)
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
        }
        if (this.canCancel) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark'))
              .fontSize(13)
              .fontColor([Light.TEXT_SECONDARY])
          }
          .width(34)
          .height(34)
          .backgroundColor(Light.PRESS_BG)
          .accessibilityText($r('app.string.mobile_questions_discard'))
          .enabled(!this.draft.submitting)
          .onClick((): void => { this.confirmDiscard(); })
        }
      }
      .width('100%')
      .visibility(this.planHeaderProvided ? Visibility.None : Visibility.Visible)
      if (this.draft.index > 0 && !this.draft.minimized && !this.draft.current().planReview &&
        !legalApproval(this.draft.current())) {
        this.PreviousAnswers()
      }
      if (this.waitState) {
        this.WaitStatus()
      }
      if (!this.draft.minimized && legalApproval(this.draft.current()) && this.approvalSubjectName().length > 0) {
        this.ApprovalSubjectBlock()
      }
      Text(this.draft.current().planReview ? $r('app.string.mobile_plan_question') : this.questionTitle())
        .fontSize(16)
        .lineHeight(23)
        .fontWeight(FontWeight.Medium)
        .fontColor(Light.TEXT)
        .visibility(this.planHeaderProvided ? Visibility.None : Visibility.Visible)
        .maxLines(this.draft.minimized ? 2 : 10000)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
      if (!this.draft.minimized) {
        if (this.riskVisible()) {
          this.ApprovalWarningBlock()
        }
        if (!this.draft.current().planReview && !legalApproval(this.draft.current())
          && this.draft.current().choices.length > 0 && !this.typeInHeader()) {
          Text(this.questionType())
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
        }
        this.QuestionContent()
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .onAreaChange((_old: Area, area: Area): void => {
      if (this.planHeaderProvided || (!this.draft.current().planReview && !this.draft.current().approvalKind)) {
        this.reviewMeasured(Number(area.height));
      }
    })
  }

  build() {
    Column({ space: 8 }) {
      Scroll(this.reviewScroller) {
        this.QuestionBody()
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.Top)
      .scrollBar(BarState.Auto)
      .edgeEffect(EdgeEffect.Spring)
      .onAreaChange((previous: Area, current: Area): void => {
        if (this.planHeaderProvided) { this.reviewViewport(Number(current.height)); }
        if (Number(current.height) < Number(previous.height)) { this.reviewGrew(); }
      })
      if (!this.draft.minimized) {
        this.QuestionActions()
      }
    }
    .width('100%')
    .height('100%')
    .enabled(this.waitState !== 'expired')
    .onTouch((event: TouchEvent): void => {
      if (event.type === TouchType.Down) { this.wait?.holdTimeout(); }
    })
    .onFocus((): void => { this.wait?.holdTimeout(); })
  }
}