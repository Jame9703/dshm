/** .52 的提问是一次性答复的整组请求。投影丢题或答复缺项时均不能部分提交。 */
import { getArray, getField, getRecord, getString } from 'connection';
import { projectAskUserQuestionRequest, questionAnswer, questionAnswerItem } from './Wire';
import type { AskUserQuestionAnswer, AskUserQuestionAnswerItem, AskUserQuestionOption } from './Wire';
import type { PendingChoice, PendingQuestion } from './Trajectory';

const CUA_APP_ACCESS: string = 'cua-app-access';
const CUA_SYSTEM_INPUT: string = 'cua-system-input';
/** 与上游 ApplicationIcon 一致的字符上限。 */
const MAX_SUBJECT_ICON_LENGTH: number = 65536;

interface CuaApprovalFields {
  rejectLabel: string;
  rememberApprove?: string;
  rememberReject?: string;
  subjectName?: string;
  subjectIcon?: string;
  displayQuestion?: string;
  displayDetail?: string;
  displayApprove?: string;
}

function cuaApprovalKindOf(id: string): string {
  if (id === CUA_APP_ACCESS) { return CUA_APP_ACCESS; }
  if (id === CUA_SYSTEM_INPUT) { return CUA_SYSTEM_INPUT; }
  return '';
}

/** 展示文案优先中文，其次英文；空白与非字符串一律忽略。 */
function localizedText(raw: Object | undefined): string | undefined {
  const zh: string | undefined = getString(raw, 'zh');
  if (zh !== undefined && zh.trim().length > 0) { return zh; }
  const en: string | undefined = getString(raw, 'en');
  if (en !== undefined && en.trim().length > 0) { return en; }
  return undefined;
}

/** 仅接受有限大小的嵌入式 PNG/JPEG data URL；远程地址、脚本与其他格式一律丢弃。 */
function embeddedSubjectIcon(raw: string | undefined): string | undefined {
  if (raw === undefined || raw.length === 0 || raw.length > MAX_SUBJECT_ICON_LENGTH) { return undefined; }
  if (!/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(raw)) { return undefined; }
  return raw;
}

function readCuaDisplay(intent: Object, fields: CuaApprovalFields): void {
  const display: Object | undefined = getRecord(intent, 'display');
  if (display === undefined) { return; }
  const question: string | undefined = localizedText(getField(display, 'question'));
  if (question !== undefined) { fields.displayQuestion = question; }
  const detail: string | undefined = localizedText(getField(display, 'detail'));
  if (detail !== undefined) { fields.displayDetail = detail; }
  const approve: string | undefined = localizedText(getField(display, 'approve'));
  if (approve !== undefined) { fields.displayApprove = approve; }
}

/**
 * 按 .52 ApplicationApproval / application-access / system-input 的真实协议解析 CUA 审批。
 * 只接受 id 与 intent 对应的两种审批；选项必须由原始 label 精确组成，多选、跳过与空文本已在调用方拒绝。
 * remember 仅在主机给出完整、互不重合且都出现在选项中的成对标签时开放；系统输入永不开放 remember。
 */
function readCuaApproval(raw: Object, approvalKind: string, approve: string, reject: string,
  labels: Set<string>): CuaApprovalFields | undefined {
  const intent: Object | undefined = getRecord(raw, 'intent');
  if (intent === undefined) { return undefined; }
  const question: string | undefined = getString(raw, 'question');
  if (question === undefined || question.trim().length === 0) { return undefined; }
  if (approve.trim().length === 0 || reject.trim().length === 0 || approve === reject) { return undefined; }
  if (approvalKind === CUA_SYSTEM_INPUT) {
    // 系统输入只在本会话生效，协议里没有 remember/subject；任何持久授权字段都视为畸形。
    if (getField(intent, 'remember') !== undefined) { return undefined; }
    if (labels.size !== 2) { return undefined; }
    const systemFields: CuaApprovalFields = { rejectLabel: reject };
    readCuaDisplay(intent, systemFields);
    return systemFields;
  }
  if (approvalKind !== CUA_APP_ACCESS) { return undefined; }
  const fields: CuaApprovalFields = { rejectLabel: reject };
  const rememberRaw: Object | undefined = getField(intent, 'remember');
  let expected: number = 2;
  if (rememberRaw !== undefined) {
    const remember: Object | undefined = getRecord(intent, 'remember');
    if (remember === undefined) { return undefined; }
    const rememberApprove: string | undefined = getString(remember, 'approve');
    const rememberReject: string | undefined = getString(remember, 'reject');
    if (rememberApprove === undefined || rememberReject === undefined) { return undefined; }
    if (rememberApprove.trim().length === 0 || rememberReject.trim().length === 0) { return undefined; }
    const distinct: boolean = rememberApprove !== approve && rememberApprove !== reject &&
      rememberReject !== approve && rememberReject !== reject && rememberApprove !== rememberReject;
    if (!distinct || !labels.has(rememberApprove) || !labels.has(rememberReject)) { return undefined; }
    expected = 4;
    fields.rememberApprove = rememberApprove;
    fields.rememberReject = rememberReject;
  }
  // 普通会话授权恰好两项，含记住恰好四项；不允许夹带协议外的额外选项。
  if (labels.size !== expected) { return undefined; }
  const subject: Object | undefined = getRecord(intent, 'subject');
  if (subject !== undefined) {
    const name: string | undefined = getString(subject, 'name');
    if (name !== undefined && name.trim().length > 0) { fields.subjectName = name; }
    const icon: string | undefined = embeddedSubjectIcon(getString(subject, 'icon'));
    if (icon !== undefined) { fields.subjectIcon = icon; }
  }
  readCuaDisplay(intent, fields);
  return fields;
}

export function pendingQuestions(request: Object): PendingQuestion[] | undefined {
  const raw = getArray(request, 'questions');
  const group = projectAskUserQuestionRequest(request);
  if (raw === undefined || raw.length === 0 || group === undefined || group.questions.length !== raw.length) {
    return undefined;
  }
  const ids: Set<string> = new Set<string>();
  const questions: PendingQuestion[] = [];
  for (let i: number = 0; i < group.questions.length; i++) {
    const q = group.questions[i];
    if (!q.id.trim() || ids.has(q.id) || (!q.question.trim() && !q.header?.trim())) { return undefined; }
    ids.add(q.id);
    const options: AskUserQuestionOption[] = q.options ?? [];
    const original = getArray(raw[i], 'options');
    if ((getField(raw[i], 'options') !== undefined && original === undefined) ||
      (original !== undefined && original.length !== options.length) ||
      (getField(raw[i], 'multiSelect') !== undefined && q.multiSelect === undefined)) {
      return undefined;
    }
    const choices: PendingChoice[] = [];
    const labels: Set<string> = new Set<string>();
    for (const option of options) {
      if (!option.label.trim() || labels.has(option.label)) { return undefined; }
      labels.add(option.label);
      choices.push({ id: option.label, label: option.label, detail: option.description ?? '' });
    }
    const plan: boolean = q.intent?.kind === 'plan-review';
    const approval: boolean = q.intent?.kind === 'approval';
    const approve: string = q.intent?.approve ?? '';
    let reject: string = '';
    if (getField(raw[i], 'intent') !== undefined) {
      if ((!plan && !approval) || raw.length !== 1 || q.multiSelect || q.detail === undefined ||
        !labels.has(approve) || (plan && choices.length > 2)) {
        return undefined;
      }
      if (approval) {
        reject = getString(getRecord(raw[i], 'intent'), 'reject') ?? '';
        if (approve === reject || !labels.has(reject)) { return undefined; }
      }
    }
    const pending: PendingQuestion = {
      id: q.id,
      title: q.question || q.header || '',
      header: q.header ?? '',
      detail: q.detail ?? '',
      choices: choices,
      multiSelect: q.multiSelect === true,
      allowFreeText: !approval,
      planReview: plan,
      approveLabel: approve,
      canSkip: !plan && !approval
    };
    // 只有 id 与 approval 意图同时匹配 .52 CUA 协议时才补齐展示/记住字段，普通提问与普通审批不受影响。
    const approvalKind: string = approval ? cuaApprovalKindOf(q.id) : '';
    if (approvalKind.length > 0) {
      const fields: CuaApprovalFields | undefined = readCuaApproval(raw[i], approvalKind, approve, reject, labels);
      if (fields === undefined) { return undefined; }
      pending.approvalKind = approvalKind;
      pending.rejectLabel = fields.rejectLabel;
      if (fields.rememberApprove !== undefined) { pending.rememberApprove = fields.rememberApprove; }
      if (fields.rememberReject !== undefined) { pending.rememberReject = fields.rememberReject; }
      if (fields.subjectName !== undefined) { pending.subjectName = fields.subjectName; }
      if (fields.subjectIcon !== undefined) { pending.subjectIcon = fields.subjectIcon; }
      if (fields.displayQuestion !== undefined) { pending.displayQuestion = fields.displayQuestion; }
      if (fields.displayDetail !== undefined) { pending.displayDetail = fields.displayDetail; }
      if (fields.displayApprove !== undefined) { pending.displayApprove = fields.displayApprove; }
    }
    questions.push(pending);
  }
  return questions;
}

function submittedLabel(question: PendingQuestion, label: string): string {
  // 方案与审批标签是精确的动作标识，CUA 的允许/拒绝/记住标签一律原样提交。
  if (question.approveLabel) { return label; }
  const stripped = label.replace(/\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i, '');
  return question.choices.some((choice: PendingChoice): boolean => choice.label === stripped) ? label : stripped;
}

export function normalizedAnswers(questions: PendingQuestion[],
  answers: AskUserQuestionAnswerItem[]): AskUserQuestionAnswer | undefined {
  if (answers.length === 0 || answers.length !== questions.length) { return undefined; }
  const byId: Map<string, AskUserQuestionAnswerItem> = new Map<string, AskUserQuestionAnswerItem>();
  for (const answer of answers) {
    if (byId.has(answer.id)) { return undefined; }
    byId.set(answer.id, answer);
  }
  const output: AskUserQuestionAnswerItem[] = [];
  for (const question of questions) {
    const answer = byId.get(question.id);
    if (answer === undefined || !Array.isArray(answer.selected) ||
      (answer.custom !== undefined && typeof answer.custom !== 'string')) { return undefined; }
    const custom: string = answer.custom?.trim() ?? '';
    if (custom && !question.allowFreeText) { return undefined; }
    const selected: string[] = [];
    const seen: Set<string> = new Set<string>();
    for (const label of answer.selected) {
      if (seen.has(label) || !question.choices.some((choice: PendingChoice): boolean => choice.label === label)) {
        return undefined;
      }
      seen.add(label);
      selected.push(submittedLabel(question, label));
    }
    if ((!question.multiSelect && selected.length > 1) || (!question.canSkip && !custom && selected.length === 0)) {
      return undefined;
    }
    // 单选的自由文本取代选项；多选可以同时提供说明。空数组仅代表明确跳过。
    output.push(questionAnswerItem(question.id, custom && !question.multiSelect ? [] : selected, custom));
  }
  return questionAnswer(output);
}