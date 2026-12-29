import { Speaker, TrajectoryKind } from 'appstate';
import type { HubSnapshot, PendingItem, TrajectoryItem } from 'appstate';
import type { MobileMossReply } from './MobileMossLoop';

/** 发起语音请求前冻结的标量。Hub 快照中的数组和映射可能继续更新，不能留作基线。 */
export interface MobileMossTurn {
  session: string;
  host: number;
  requestId: string;
  text: string;
  afterSeq: number;
  expectedTurn: number;
}

function mossEventSeq(item: TrajectoryItem): number {
  if (!/^ev-[0-9]+$/.test(item.id)) { return -1; }
  const seq: number = Number(item.id.slice(3));
  return Number.isSafeInteger(seq) ? seq : -1;
}

function mossTurnBlocked(snapshot: HubSnapshot): boolean {
  return !snapshot.connected || !snapshot.selectedSessionId || !!snapshot.subagentParentId ||
    snapshot.subagentReadOnly || snapshot.archivedSessionIds.includes(snapshot.selectedSessionId) ||
    snapshot.planPending || snapshot.outbox > 0 ||
    (snapshot.goalPhase === 'active' && snapshot.goalActivation !== 'disarmed') ||
    snapshot.pending.some((item: PendingItem): boolean => !item.sessionId || item.sessionId === snapshot.selectedSessionId);
}

/** 入口展示不遍历历史。首次创建已选中空会话时，首帧可能仍在路上。 */
export function mossTurnAvailable(snapshot: HubSnapshot): boolean {
  return !mossTurnBlocked(snapshot) && !snapshot.running && snapshot.queued.length === 0 &&
    snapshot.activeRetrySeq === 0 && Number.isSafeInteger(snapshot.visibleCompletedTurn) &&
    snapshot.visibleCompletedTurn >= 0 && (!snapshot.historyLoading ||
      (snapshot.visibleCompletedTurn === 0 && snapshot.trajectory.length === 0));
}

/** 仅用于 sendPreparedPrompt(session, text, [], requestId)，不读取或消费待发附件。 */
export function mossTurnStart(snapshot: HubSnapshot, text: string, requestId: string): MobileMossTurn | undefined {
  if (!text.trim() || !requestId || !mossTurnAvailable(snapshot)) {
    return undefined;
  }
  let afterSeq: number = -1;
  for (const item of snapshot.trajectory) {
    if (item.streaming || item.promptRequestId === requestId) { return undefined; }
    afterSeq = Math.max(afterSeq, mossEventSeq(item));
  }
  return {
    session: snapshot.selectedSessionId, host: snapshot.sessionActionHost, requestId: requestId, text: text,
    afterSeq: afterSeq, expectedTurn: snapshot.visibleCompletedTurn + 1
  };
}

/** 只认本请求的用户事件和同一轮已结束的最终正文。历史补页、工具步骤和流式分片均不播报。 */
export function mossTurnReply(snapshot: HubSnapshot, turn: MobileMossTurn): MobileMossReply {
  if (snapshot.sessionActionHost !== turn.host || snapshot.selectedSessionId !== turn.session ||
    mossTurnBlocked(snapshot)) {
    return { state: 'blocked' };
  }
  if (snapshot.historyLoading) { return { state: 'waiting' }; }
  if (snapshot.visibleCompletedTurn > turn.expectedTurn) { return { state: 'failed' }; }
  let promptSeq: number = -1;
  let answer: TrajectoryItem | undefined = undefined;
  let answerSeq: number = -1;
  for (const item of snapshot.trajectory) {
    if (item.streaming) { return { state: 'waiting' }; }
    const seq: number = mossEventSeq(item);
    if (seq <= turn.afterSeq) { continue; }
    if (item.stoppedByUser || item.outputLimited || item.turnFailure) { return { state: 'failed' }; }
    if (item.kind !== TrajectoryKind.MESSAGE) { continue; }
    if (item.internal && !item.humanPrompt) { continue; }
    if (item.speaker === Speaker.USER) {
      if (item.hostContext && !item.humanPrompt) { continue; }
      if (promptSeq >= 0 || item.internal || !item.humanPrompt || item.promptRequestId !== turn.requestId ||
        item.body !== turn.text || item.userAttachments?.length) {
        return { state: 'blocked' };
      }
      promptSeq = seq;
    } else if (item.speaker === Speaker.ASSISTANT) {
      if (promptSeq < 0 || seq <= promptSeq || item.artifactTurn !== turn.expectedTurn) {
        return { state: 'failed' };
      }
      if (seq > answerSeq) {
        answer = item;
        answerSeq = seq;
      }
    }
  }
  if (snapshot.queued.length > 0) {
    // 发送被接受后，自己的消息可能还短暂留在 inbox，不能将其当成已执行。
    if (snapshot.visibleCompletedTurn < turn.expectedTurn) { return { state: 'waiting' }; }
    return { state: 'blocked' };
  }
  if (snapshot.running || snapshot.activeRetrySeq > 0 || snapshot.visibleCompletedTurn < turn.expectedTurn) {
    return { state: 'waiting' };
  }
  if (!answer || !answer.body.trim()) { return { state: 'failed' }; }
  // 成功边界来自连续的 turn/start 至 turn/end。分支会话也可验证，不能用是否可再分支代替。
  const cuts: Map<string, number> = snapshot.completedReplySeq ?? snapshot.replyForkSeq;
  const end: number | undefined = cuts.get(answer.id);
  if (!snapshot.completedReplySeq && cuts.size === 0) { return { state: 'waiting' }; }
  if (end === undefined || end <= answerSeq) { return { state: 'failed' }; }
  return { state: 'ready', text: answer.body };
}
