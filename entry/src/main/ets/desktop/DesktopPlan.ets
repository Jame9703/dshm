import { projectSessionPage } from 'appstate';
import { getBoolean, getNumber, getRecord, getString, parseJson } from 'connection';
import { SESSION_EVENTS_ENDPOINT, SESSION_PAGE_ENDPOINT } from 'dshcompat';
import type { DesktopHostActions } from './DesktopHostActions';

export interface DesktopPlanDocument {
  callId: string;
  title: string;
  markdown: string;
  sequence?: number;
  reviewKey?: string;
}

export interface DesktopSubmittedPlanDocument extends DesktopPlanDocument {
  sequence: number;
}

export interface DesktopPlanReview {
  document: DesktopPlanDocument;
  questionId: string;
  question: string;
  approve: string;
  approveDescription: string;
  summary: string;
}

export function desktopPlanTitle(markdown: string): string {
  const first = markdown.trim().split('\n', 1)[0] ?? '';
  return first.replace(new RegExp('^#{1,6}\\s+'), '').trim() || '计划';
}

const SUBMITTED_PLAN_HEADING: RegExp = new RegExp('^#\\s+(\\S[^\\r\\n]*)');

export function desktopSubmittedPlanTitle(markdown: string): string | undefined {
  return SUBMITTED_PLAN_HEADING.exec(markdown.trim())?.[1];
}

export function desktopPlanMode(projection?: Object): boolean | undefined {
  const plan = getRecord(getRecord(projection, 'values'), 'plan');
  const active = getBoolean(plan, 'active');
  return active === undefined ? undefined : (getBoolean(plan, 'pending') === true ? !active : active);
}

export function desktopSubmittedPlan(event?: Object): DesktopSubmittedPlanDocument | undefined {
  const kind = getString(event, 'type');
  if (kind !== 'tool/call' && kind !== 'tool/ptc-dispatch-start' && kind !== 'tool/ptc-dispatch') {
    return undefined;
  }
  const data = getRecord(event, 'data');
  if (getString(data, 'name') !== 'exit_plan_mode') {
    return undefined;
  }
  const callId = getString(data, kind === 'tool/call' ? 'callId' : 'subCallId') ?? '';
  const args = kind === 'tool/call' ? parseJson(getString(data, 'arguments') ?? '') : getRecord(data, 'arguments');
  const markdown = getString(args, 'plan') ?? '';
  const title = desktopSubmittedPlanTitle(markdown);
  const sequence = getNumber(event, 'seq') ?? -1;
  if (!callId || !Number.isSafeInteger(sequence) || sequence < 0 || title === undefined) {
    return undefined;
  }
  return { callId: callId, title: title, markdown: markdown, sequence: sequence };
}

function findPlanMarkdown(records: Object[], callId: string, sequence?: number): string {
  for (const row of records) {
    const plan = desktopSubmittedPlan(getRecord(row, 'event'));
    if (plan?.callId === callId && (sequence === undefined || plan.sequence === sequence)) { return plan.markdown; }
  }
  return '';
}

export async function readDesktopPlan(host: DesktopHostActions, address: Object,
  target: DesktopPlanDocument, isCurrent: () => boolean): Promise<string> {
  if (!target.callId || !isCurrent()) { return ''; }
  const sequence = target.sequence;
  if (sequence !== undefined) {
    if (!Number.isSafeInteger(sequence) || sequence < 0) { return ''; }
    const result = await host.call(SESSION_PAGE_ENDPOINT, {
      'address': address, 'throughSeq': sequence, 'maxMessages': 1
    });
    return result.ok && isCurrent() ?
      findPlanMarkdown(projectSessionPage(result.value).records, target.callId, sequence) : '';
  }

  // The first history read fixes the cut for this exact invocation lookup.
  const first = await host.call(SESSION_EVENTS_ENDPOINT, { 'address': address });
  const throughSeq = getNumber(first.value, 'cursor');
  if (!first.ok || !isCurrent() || throughSeq === undefined || !Number.isSafeInteger(throughSeq) || throughSeq < 0) {
    return '';
  }
  let previousCut = throughSeq + 1;
  let page = projectSessionPage(first.value);
  while (isCurrent()) {
    const markdown = findPlanMarkdown(page.records, target.callId);
    if (markdown || !page.hasMore) { return markdown; }
    const beforeSeq = getNumber(getRecord(page.records[0], 'event'), 'seq');
    if (beforeSeq === undefined || !Number.isSafeInteger(beforeSeq) || beforeSeq <= 0 || beforeSeq >= previousCut) {
      return '';
    }
    previousCut = beforeSeq;
    const result = await host.call(SESSION_PAGE_ENDPOINT, {
      'address': address, 'throughSeq': throughSeq, 'beforeSeq': beforeSeq
    });
    if (!result.ok || !isCurrent()) { return ''; }
    page = projectSessionPage(result.value);
  }
  return '';
}
