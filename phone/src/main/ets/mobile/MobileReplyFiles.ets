/**
 * 手机原生行内文件引用索引：只读轨迹中已投影、已校验的同轮文件事实。
 */
import { Speaker, ToolState, TrajectoryKind } from 'appstate';
import type { PresentedDocument, TrajectoryItem } from 'appstate';
import { getString, parseJson } from 'connection';
import { workspaceFile } from './MobileFileLink';

interface ReplyClosing {
  id: string;
  turn: number;
  end: number;
}

interface FileCandidate {
  seq: number;
  raw: string;
  target: string;
  argument: string;
}

function closingOf(item: TrajectoryItem, completed: Map<string, number>): ReplyClosing | undefined {
  if (item.kind !== TrajectoryKind.MESSAGE || item.speaker !== Speaker.ASSISTANT ||
    item.internal || item.streaming || item.id.length === 0) { return undefined; }
  const turn: number | undefined = item.artifactTurn;
  const seq: number | undefined = item.wireSeq;
  const end: number | undefined = completed.get(item.id);
  if (turn === undefined || !Number.isSafeInteger(turn) || turn < 1 ||
    seq === undefined || !Number.isSafeInteger(seq) || seq < 1 ||
    end === undefined || !Number.isSafeInteger(end) || seq >= end) { return undefined; }
  return { id: item.id, turn: turn, end: end };
}

function makeCandidate(seq: number, raw: string, argument: string, workspace: string): FileCandidate | undefined {
  if (raw.length === 0) { return undefined; }
  const link = workspaceFile(raw, workspace, 0);
  if (link === undefined) { return undefined; }
  let argPath: string = '';
  if (argument.length > 0 && argument.length <= 4096) {
    const argLink = workspaceFile(argument, workspace, 0);
    if (argLink !== undefined && argLink.path === link.path) { argPath = argument; }
  }
  return { seq: seq, raw: raw, target: link.path, argument: argPath };
}

function toolCandidate(item: TrajectoryItem, turn: number, maxSeq: number,
  workspace: string): FileCandidate | undefined {
  if (item.kind !== TrajectoryKind.TOOL || item.streaming || item.internal ||
    (item.toolName !== 'write' && item.toolName !== 'edit') ||
    item.toolState !== ToolState.SUCCESS || item.toolDiffStatus === 'nested') { return undefined; }
  const callId: string = item.callId;
  const callTurn: number | undefined = item.toolCallTurn;
  const change = item.toolChange;
  const seq: number | undefined = item.wireSeq;
  if (change === undefined || callId.length === 0 || callId.length > 256 ||
    item.id !== 'ev-call-' + callId || callTurn === undefined ||
    !Number.isSafeInteger(callTurn) || callTurn < 1 || callTurn !== turn ||
    item.toolSuccessTurn !== callTurn || seq === undefined || !Number.isSafeInteger(seq) ||
    item.toolChangeSeq !== change.seq || item.toolChangeTurn !== callTurn ||
    change.callId !== callId || change.turn !== callTurn ||
    !Number.isSafeInteger(change.seq) || change.seq < 1 ||
    seq > maxSeq || change.seq > maxSeq || change.path.length === 0) { return undefined; }
  const operationOk: boolean = item.toolName === 'edit' ? change.operation === 'edit'
    : (change.operation === 'create' || change.operation === 'update');
  if (!operationOk) { return undefined; }
  let argument: string = '';
  if (item.toolArgs.length <= 65536) {
    const args: Object | undefined = parseJson(item.toolArgs);
    const argPath: string | undefined = getString(args, 'file_path');
    if (argPath !== undefined) { argument = argPath; }
  }
  return makeCandidate(seq > change.seq ? seq : change.seq, change.path, argument, workspace);
}

function addKey(index: Map<string, string>, conflicts: Set<string>, key: string, target: string): void {
  if (key.length === 0 || conflicts.has(key)) { return; }
  const existing: string | undefined = index.get(key);
  if (existing === undefined) {
    index.set(key, target);
  } else if (existing !== target) {
    index.delete(key);
    conflicts.add(key);
  }
}

/** 按收尾助手消息生成行内文件引用解析表；同名指向不同目标时省略该键。 */
export function replyFileIndex(trajectory: TrajectoryItem[], completed: Map<string, number>,
  workspace: string): Map<string, Map<string, string>> {
  const result = new Map<string, Map<string, string>>();
  if (workspace.length === 0 || completed.size === 0 || trajectory.length === 0) { return result; }
  const closings: ReplyClosing[] = [];
  const turnEnds: Map<number, number> = new Map<number, number>();
  for (const item of trajectory) {
    const closing: ReplyClosing | undefined = closingOf(item, completed);
    if (closing === undefined) { continue; }
    closings.push(closing);
    const prior: number | undefined = turnEnds.get(closing.turn);
    if (prior === undefined || closing.end > prior) { turnEnds.set(closing.turn, closing.end); }
  }
  if (closings.length === 0) { return result; }
  const candidates: Map<number, FileCandidate[]> = new Map<number, FileCandidate[]>();
  for (const item of trajectory) {
    if (item.streaming || item.internal || item.wireSeq === undefined ||
      !Number.isSafeInteger(item.wireSeq) || item.wireSeq < 1) { continue; }
    if (item.kind === TrajectoryKind.DELIVERABLE && item.presentedTurn !== undefined) {
      const turn: number = item.presentedTurn;
      const maxSeq: number | undefined = turnEnds.get(turn);
      const docs: PresentedDocument[] | undefined = item.presentedDocuments;
      if (maxSeq === undefined || item.wireSeq > maxSeq || docs === undefined) { continue; }
      let list: FileCandidate[] | undefined = candidates.get(turn);
      if (list === undefined) {
        list = [];
        candidates.set(turn, list);
      }
      for (const doc of docs) {
        const candidate: FileCandidate | undefined = makeCandidate(item.wireSeq, doc.path, '', workspace);
        if (candidate !== undefined) { list.push(candidate); }
      }
    } else if (item.kind === TrajectoryKind.TOOL && item.toolCallTurn !== undefined) {
      const turn: number = item.toolCallTurn;
      const maxSeq: number | undefined = turnEnds.get(turn);
      if (maxSeq === undefined || item.wireSeq > maxSeq) { continue; }
      const candidate: FileCandidate | undefined = toolCandidate(item, turn, maxSeq, workspace);
      if (candidate !== undefined) {
        let list: FileCandidate[] | undefined = candidates.get(turn);
        if (list === undefined) {
          list = [];
          candidates.set(turn, list);
        }
        list.push(candidate);
      }
    }
  }
  for (const closing of closings) {
    const list: FileCandidate[] | undefined = candidates.get(closing.turn);
    if (list === undefined) { continue; }
    const index: Map<string, string> = new Map<string, string>();
    const conflicts: Set<string> = new Set<string>();
    for (const entry of list) {
      if (entry.seq > closing.end) { continue; }
      addKey(index, conflicts, entry.raw, entry.target);
      addKey(index, conflicts, entry.target, entry.target);
      const slash: number = entry.target.lastIndexOf('/');
      const base: string = slash < 0 ? entry.target : entry.target.substring(slash + 1);
      addKey(index, conflicts, base, entry.target);
      addKey(index, conflicts, entry.argument, entry.target);
    }
    if (index.size > 0) { result.set(closing.id, index); }
  }
  return result;
}
