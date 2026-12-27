/** .52 的提问是一次性答复的整组请求。投影丢题或答复缺项时均不能部分提交。 */
import { getArray, getField, getRecord, getString } from 'connection';
import { projectAskUserQuestionRequest, questionAnswer, questionAnswerItem } from './Wire';
import type { AskUserQuestionAnswer, AskUserQuestionAnswerItem, AskUserQuestionOption } from './Wire';
import type { PendingChoice, PendingQuestion } from './Trajectory';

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
    if (getField(raw[i], 'intent') !== undefined) {
      if ((!plan && !approval) || raw.length !== 1 || q.multiSelect || q.detail === undefined ||
        !labels.has(approve) || (plan && choices.length > 2)) {
        return undefined;
      }
      if (approval) {
        const reject = getString(getRecord(raw[i], 'intent'), 'reject') ?? '';
        if (approve === reject || !labels.has(reject)) { return undefined; }
      }
    }
    questions.push({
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
    });
  }
  return questions;
}

function submittedLabel(question: PendingQuestion, label: string): string {
  // 方案与审批标签是精确的动作标识。普通推荐标签与 WebUI 的 submittedLabel 对齐。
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
