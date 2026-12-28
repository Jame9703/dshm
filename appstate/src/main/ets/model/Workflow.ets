/**
 * .52 `dsh-client-ui-workflow-run` 工作流运行记录投影契约与纯函数。
 *
 * 四种持久事件 `tool-workflow/run-start|agent-start|agent-end|run-end`
 * 折叠为一条 `TrajectoryKind.WORKFLOW` 条目；成员 `seq` 是运行内序号，
 * 与日志事件 `seq` 无关。缺少 `run-start` 的更新由 SessionHub 暂存，
 * 不产生可见条目，待 start 到账后合并。
 */

import { getField, getNumber, getString } from 'connection';

export const WORKFLOW_STATUS_RUNNING: string = 'running';
export const WORKFLOW_STATUS_COMPLETED: string = 'completed';
export const WORKFLOW_STATUS_FAILED: string = 'failed';
export const WORKFLOW_STATUS_CANCELLED: string = 'cancelled';
export const WORKFLOW_STATUS_INTERRUPTED: string = 'interrupted';

export interface WorkflowMember {
  seq: number;
  label: string;
  phase?: string;
  childId: string;
  status: string;
}

export interface WorkflowInfo {
  id: string;
  name: string;
  status: string;
  members: WorkflowMember[];
}

export interface WorkflowPhaseGroup {
  /** 对齐上游 workflowPhaseKey：缺省与空串是不同相位身份。 */
  key: string;
  hasPhase: boolean;
  phase: string;
  members: WorkflowMember[];
}

function validRunId(value: string | undefined): boolean {
  return value !== undefined && value.length > 0 && value.length <= 256 &&
    !/[\s\u0000-\u001f\u007f-\u009f]/.test(value);
}

function validText(value: string | undefined, limit: number, allowEmpty: boolean): boolean {
  if (value === undefined || value.length > limit) {
    return false;
  }
  if (!allowEmpty && value.length === 0) {
    return false;
  }
  return !/[\u0000-\u001f\u007f-\u009f]/.test(value);
}

export function workflowItemId(runId: string): string {
  return 'ev-workflow-' + runId.length + ':' + runId;
}

export function workflowPhaseKey(phase: string | undefined): string {
  return phase === undefined ? 'missing' : 'value:' + phase.length + ':' + phase;
}

function cloneMember(member: WorkflowMember): WorkflowMember {
  const copy: WorkflowMember = {
    seq: member.seq,
    label: member.label,
    childId: member.childId,
    status: member.status
  };
  if (member.phase !== undefined) {
    copy.phase = member.phase;
  }
  return copy;
}

export function cloneWorkflowInfo(info: WorkflowInfo): WorkflowInfo {
  const members: WorkflowMember[] = [];
  for (let i = 0; i < info.members.length; i++) {
    members.push(cloneMember(info.members[i]));
  }
  return { id: info.id, name: info.name, status: info.status, members: members };
}

function statusRank(status: string): number {
  if (status === WORKFLOW_STATUS_COMPLETED || status === WORKFLOW_STATUS_FAILED ||
    status === WORKFLOW_STATUS_CANCELLED) {
    return 2;
  }
  if (status === WORKFLOW_STATUS_INTERRUPTED) {
    return 1;
  }
  return 0;
}

function pickStatus(previous: string, next: string): string {
  const previousRank: number = statusRank(previous);
  const nextRank: number = statusRank(next);
  if (nextRank > previousRank) {
    return next;
  }
  if (previousRank > nextRank) {
    return previous;
  }
  if (next !== WORKFLOW_STATUS_RUNNING) {
    return next;
  }
  return previous;
}

function statusFromStopReason(reason: string | undefined): string {
  if (reason === 'completed') { return WORKFLOW_STATUS_COMPLETED; }
  if (reason === 'cancelled') { return WORKFLOW_STATUS_CANCELLED; }
  if (reason === 'error') { return WORKFLOW_STATUS_FAILED; }
  return '';
}

function statusFromOutcome(outcome: string | undefined): string {
  if (outcome === 'completed') { return WORKFLOW_STATUS_COMPLETED; }
  if (outcome === 'failed') { return WORKFLOW_STATUS_FAILED; }
  if (outcome === 'cancelled') { return WORKFLOW_STATUS_CANCELLED; }
  return '';
}

/** 将单条 tool-workflow 事件解析为增量 WorkflowInfo；非法载荷返回 undefined。 */
export function workflowEventInfo(eventType: string, data: Object | undefined): WorkflowInfo | undefined {
  if (data === undefined) {
    return undefined;
  }
  const runId: string | undefined = getString(data, 'runId');
  if (!validRunId(runId) || runId === undefined) {
    return undefined;
  }
  if (eventType === 'tool-workflow/run-start') {
    const name: string | undefined = getString(data, 'name');
    if (!validText(name, 512, true) || name === undefined) {
      return undefined;
    }
    return { id: runId, name: name, status: WORKFLOW_STATUS_RUNNING, members: [] };
  }
  if (eventType === 'tool-workflow/agent-start') {
    const seq: number | undefined = getNumber(data, 'seq');
    const label: string | undefined = getString(data, 'label');
    const childId: string | undefined = getString(data, 'childId');
    if (seq === undefined || !Number.isSafeInteger(seq) || seq < 1 ||
      !validText(label, 512, true) || label === undefined ||
      !validText(childId, 256, false) || childId === undefined) {
      return undefined;
    }
    let phase: string | undefined = undefined;
    if (getField(data, 'phase') !== undefined) {
      const rawPhase: string | undefined = getString(data, 'phase');
      if (rawPhase === undefined || rawPhase.length > 512 || /[\u0000-\u001f\u007f-\u009f]/.test(rawPhase)) {
        return undefined;
      }
      phase = rawPhase;
    }
    const member: WorkflowMember = {
      seq: seq,
      label: label,
      childId: childId,
      status: WORKFLOW_STATUS_RUNNING
    };
    if (phase !== undefined) {
      member.phase = phase;
    }
    return { id: runId, name: '', status: WORKFLOW_STATUS_RUNNING, members: [member] };
  }
  if (eventType === 'tool-workflow/agent-end') {
    const seq: number | undefined = getNumber(data, 'seq');
    if (seq === undefined || !Number.isSafeInteger(seq) || seq < 1) {
      return undefined;
    }
    const status: string = statusFromOutcome(getString(data, 'outcome'));
    if (status.length === 0) {
      return undefined;
    }
    return {
      id: runId,
      name: '',
      status: WORKFLOW_STATUS_RUNNING,
      members: [{
        seq: seq,
        label: '',
        childId: '',
        status: status
      }]
    };
  }
  if (eventType === 'tool-workflow/run-end') {
    const status: string = statusFromStopReason(getString(data, 'stopReason'));
    if (status.length === 0) {
      return undefined;
    }
    return { id: runId, name: '', status: status, members: [] };
  }
  return undefined;
}

/** 合并两份投影（跨页/去重），始终返回全新引用以便 UI 刷新。 */
export function mergeWorkflowInfo(previous: WorkflowInfo | undefined,
  next: WorkflowInfo | undefined): WorkflowInfo | undefined {
  if (previous === undefined && next === undefined) {
    return undefined;
  }
  if (previous === undefined && next !== undefined) {
    return cloneWorkflowInfo(next);
  }
  if (previous !== undefined && next === undefined) {
    return cloneWorkflowInfo(previous);
  }
  if (previous === undefined || next === undefined) {
    return undefined;
  }
  const id: string = previous.id.length > 0 ? previous.id : next.id;
  const name: string = next.name.length > 0 ? next.name : previous.name;
  const status: string = pickStatus(previous.status, next.status);
  const merged: WorkflowMember[] = [];
  for (let i = 0; i < previous.members.length; i++) {
    merged.push(cloneMember(previous.members[i]));
  }
  for (let i = 0; i < next.members.length; i++) {
    const incoming: WorkflowMember = next.members[i];
    let at: number = -1;
    for (let j = 0; j < merged.length; j++) {
      if (merged[j].seq === incoming.seq) {
        at = j;
        break;
      }
    }
    if (at < 0) {
      // 仅 agent-end 的投影不带 label/childId：未见对应 agent-start 时不得生成幽灵成员。
      if (incoming.childId.length === 0) {
        continue;
      }
      merged.push(cloneMember(incoming));
      continue;
    }
    const current: WorkflowMember = merged[at];
    const combined: WorkflowMember = {
      seq: current.seq,
      label: incoming.label.length > 0 ? incoming.label : current.label,
      childId: incoming.childId.length > 0 ? incoming.childId : current.childId,
      status: pickStatus(current.status, incoming.status)
    };
    const phase: string | undefined = incoming.phase !== undefined ? incoming.phase : current.phase;
    if (phase !== undefined) {
      combined.phase = phase;
    }
    merged[at] = combined;
  }
  return { id: id, name: name, status: status, members: merged };
}

/** 将单条事件应用到已有状态（可为 undefined，用于暂存缺 start 的更新）。 */
export function applyWorkflowEvent(current: WorkflowInfo | undefined, eventType: string,
  data: Object | undefined): WorkflowInfo | undefined {
  const patch: WorkflowInfo | undefined = workflowEventInfo(eventType, data);
  if (patch === undefined) {
    return undefined;
  }
  if (eventType === 'tool-workflow/run-start') {
    if (current === undefined) {
      return patch;
    }
    const merged: WorkflowInfo | undefined = mergeWorkflowInfo(current, patch);
    if (merged === undefined) {
      return patch;
    }
    if (patch.name.length > 0) {
      merged.name = patch.name;
    }
    return merged;
  }
  return mergeWorkflowInfo(current, patch);
}

/** 仅未收到 run-end 且位于被中断/分叉轮次的运行会转 interrupted。 */
export function abandonWorkflow(info: WorkflowInfo): WorkflowInfo {
  const abandoned: boolean = info.status === WORKFLOW_STATUS_RUNNING;
  const members: WorkflowMember[] = [];
  for (let i = 0; i < info.members.length; i++) {
    const source: WorkflowMember = info.members[i];
    const copy: WorkflowMember = {
      seq: source.seq,
      label: source.label,
      childId: source.childId,
      status: abandoned && source.status === WORKFLOW_STATUS_RUNNING
        ? WORKFLOW_STATUS_INTERRUPTED : source.status
    };
    if (source.phase !== undefined) {
      copy.phase = source.phase;
    }
    members.push(copy);
  }
  return {
    id: info.id,
    name: info.name,
    status: abandoned ? WORKFLOW_STATUS_INTERRUPTED : info.status,
    members: members
  };
}

/** 按首次出现顺序分组相位；缺省 phase 与空串保持不同分组。 */
export function workflowPhaseGroups(info: WorkflowInfo): WorkflowPhaseGroup[] {
  const groups: WorkflowPhaseGroup[] = [];
  const keys: string[] = [];
  for (let i = 0; i < info.members.length; i++) {
    const member: WorkflowMember = info.members[i];
    const key: string = workflowPhaseKey(member.phase);
    let at: number = -1;
    for (let j = 0; j < keys.length; j++) {
      if (keys[j] === key) {
        at = j;
        break;
      }
    }
    if (at < 0) {
      const group: WorkflowPhaseGroup = {
        key: key,
        hasPhase: member.phase !== undefined,
        phase: member.phase === undefined ? '' : member.phase,
        members: [cloneMember(member)]
      };
      keys.push(key);
      groups.push(group);
    } else {
      groups[at].members.push(cloneMember(member));
    }
  }
  return groups;
}
