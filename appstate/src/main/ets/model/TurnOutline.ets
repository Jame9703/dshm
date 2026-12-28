/**
 * .52 `turnOutline` 投影的严格只读投影（纯函数，不访问网络/设备）。
 *
 * 对齐上游 `dsh-session-turn-outline/src/projection.ts` 的 wire schema 与
 * `dsh-client-ui-chat/src/client/chat/turn-rail-items.ts` 的消费约束：
 *   · `session/projections` 仅在 `kind === 'sequenced'` 时交付 `values.turnOutline`；
 *   · 每条包含 `turn/seq/prompt/response` 四个自有字段；
 *   · `turn` 必须为非负安全整数并严格递增，`seq` 必须为非负安全整数并严格递增；
 *   · `prompt` 最长 50、`response` 最长 120（与上游预览预算一致）。
 * 任一字段不可信时整份大纲作废返回空数组，不猜值、不降级展示未知正文。
 */

import { getArray, getNumber, getRecord, getString, isRecord } from 'connection';

/** 手机端轮次导航的一个标记（与 WebUI TurnRailItem 的 turn/seq/预览对齐）。 */
export interface MobileTurnMark {
  turn: number;
  seq: number;
  prompt: string;
  response: string;
}

export const TURN_PROMPT_PREVIEW_LIMIT: number = 50;
export const TURN_RESPONSE_PREVIEW_LIMIT: number = 120;

const TURN_MARK_KEYS: string[] = ['turn', 'seq', 'prompt', 'response'];

function hasOnlyMarkKeys(entry: Object): boolean {
  const keys: string[] = Object.keys(entry);
  if (keys.length !== TURN_MARK_KEYS.length) {
    return false;
  }
  for (let i: number = 0; i < keys.length; i++) {
    if (TURN_MARK_KEYS.indexOf(keys[i]) < 0) {
      return false;
    }
  }
  return true;
}

function isNonNegativeSafeInt(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && (value !== 0 || 1 / value > 0);
}

/**
 * 从 `session/projections` 回复值中严格解析整段轮次大纲。
 * 不可用（非 sequenced、缺失/非数组）或任一条不可信都返回空数组。
 */
export function projectTurnOutline(reply: Object | undefined): MobileTurnMark[] {
  if (!isRecord(reply)) {
    return [];
  }
  if (getString(reply, 'kind') !== 'sequenced') {
    return [];
  }
  const values: Object | undefined = getRecord(reply, 'values');
  if (values === undefined) {
    return [];
  }
  const raw: Object[] | undefined = getArray(values, 'turnOutline');
  if (raw === undefined) {
    return [];
  }
  const marks: MobileTurnMark[] = [];
  let previousTurn: number = -1;
  let previousSeq: number = -1;
  for (let i: number = 0; i < raw.length; i++) {
    const item: Object = raw[i];
    if (!isRecord(item) || !hasOnlyMarkKeys(item)) {
      return [];
    }
    const turn: number | undefined = getNumber(item, 'turn');
    const seq: number | undefined = getNumber(item, 'seq');
    if (turn === undefined || seq === undefined) {
      return [];
    }
    if (!isNonNegativeSafeInt(turn) || !isNonNegativeSafeInt(seq)) {
      return [];
    }
    if (turn <= previousTurn || seq <= previousSeq) {
      return [];
    }
    const prompt: string | undefined = getString(item, 'prompt');
    const response: string | undefined = getString(item, 'response');
    if (prompt === undefined || response === undefined
      || prompt.length > TURN_PROMPT_PREVIEW_LIMIT || response.length > TURN_RESPONSE_PREVIEW_LIMIT) {
      return [];
    }
    marks.push({ turn: turn, seq: seq, prompt: prompt, response: response });
    previousTurn = turn;
    previousSeq = seq;
  }
  return marks;
}