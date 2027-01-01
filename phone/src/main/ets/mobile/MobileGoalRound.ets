/**
 * 解析宿主渲染的同一会话目标轮次唤醒正文，仅供已核实的唤醒行点击后展示目标与轮次上限。
 * 纯函数，无导入、无日志，也不负责敏感信息遮罩；展示前由调用方自行遮罩。
 */
export interface MobileGoalRound {
  objective: string;
  round: number;
  limit: number;
}

const GOAL_ROUND_HEAD: string = '<goal_round>\nObjective: ';
const GOAL_ROUND_ROUND: string = '\nRound: ';
const GOAL_ROUND_SPLIT: string = '\n\n';
const GOAL_ROUND_TAIL: string = '\n</goal_round>';
const MAX_BODY_LENGTH: number = 32768;
const MAX_OBJECTIVE_LENGTH: number = 8192;
const MIN_INSTRUCTION_LENGTH: number = 64;
const MAX_INSTRUCTION_LENGTH: number = 4096;
const CONTROL_PATTERN: RegExp =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const PSEUDO_TAG_PATTERN: RegExp = /<\/?goal_round/i;
const PSEUDO_LINE_PATTERN: RegExp = /(?:^|[\r\n])[ \t]*(?:Objective|Round):/i;
const PRINTABLE_INSTRUCTION: RegExp = /^[\u0020-\u007e]+$/;
const ROUND_DIGITS: RegExp = /^[1-9][0-9]*$/;

export function parseMobileGoalRound(body: string, round: number): MobileGoalRound | undefined {
  if (typeof body !== 'string' || typeof round !== 'number') { return undefined; }
  if (!Number.isSafeInteger(round) || round <= 0) { return undefined; }
  if (body.length === 0 || body.length > MAX_BODY_LENGTH) { return undefined; }
  if (!body.startsWith(GOAL_ROUND_HEAD)) { return undefined; }
  const objectiveStart: number = GOAL_ROUND_HEAD.length;
  if (body.charCodeAt(objectiveStart) !== 0x22) { return undefined; }
  let quoteEnd: number = objectiveStart + 1;
  let closed: boolean = false;
  while (quoteEnd < body.length) {
    const code: number = body.charCodeAt(quoteEnd);
    if (code === 0x22) {
      closed = true;
      break;
    }
    if (code === 0x5c) {
      if (quoteEnd + 1 >= body.length) { return undefined; }
      quoteEnd += 2;
      continue;
    }
    if (code < 0x20) { return undefined; }
    quoteEnd++;
  }
  if (!closed) { return undefined; }
  const encoded: string = body.slice(objectiveStart, quoteEnd + 1);
  if (encoded.length > MAX_OBJECTIVE_LENGTH * 6 + 2) { return undefined; }
  const roundMarker: number = quoteEnd + 1;
  if (!body.startsWith(GOAL_ROUND_ROUND, roundMarker)) { return undefined; }
  const roundStart: number = roundMarker + GOAL_ROUND_ROUND.length;
  const roundEnd: number = body.indexOf(GOAL_ROUND_SPLIT, roundStart);
  if (roundEnd < 0) { return undefined; }
  const roundField: string = body.slice(roundStart, roundEnd);
  const slash: number = roundField.indexOf('/');
  if (slash <= 0 || slash !== roundField.lastIndexOf('/')) { return undefined; }
  const roundDigits: string = roundField.slice(0, slash);
  const limitDigits: string = roundField.slice(slash + 1);
  if (!ROUND_DIGITS.test(roundDigits) || !ROUND_DIGITS.test(limitDigits)) { return undefined; }
  if (roundDigits.length > 16 || limitDigits.length > 16) { return undefined; }
  if (roundDigits !== String(round)) { return undefined; }
  const limit: number = Number(limitDigits);
  if (!Number.isSafeInteger(limit) || limit < round) { return undefined; }
  const rest: string = body.slice(roundEnd + GOAL_ROUND_SPLIT.length);
  if (!rest.endsWith(GOAL_ROUND_TAIL)) { return undefined; }
  const instruction: string = rest.slice(0, rest.length - GOAL_ROUND_TAIL.length);
  if (instruction.length < MIN_INSTRUCTION_LENGTH || instruction.length > MAX_INSTRUCTION_LENGTH) {
    return undefined;
  }
  if (instruction.trim() !== instruction || !instruction.endsWith('.') ||
    !PRINTABLE_INSTRUCTION.test(instruction) || instruction.indexOf('<') >= 0 || instruction.indexOf('>') >= 0) {
    return undefined;
  }
  let objective: string = '';
  try {
    const parsed: string = JSON.parse(encoded);
    if (typeof parsed !== 'string') { return undefined; }
    objective = parsed;
  } catch (_err) {
    return undefined;
  }
  if (objective.length === 0 || objective.length > MAX_OBJECTIVE_LENGTH) { return undefined; }
  if (objective.trim() !== objective) { return undefined; }
  if (CONTROL_PATTERN.test(objective)) { return undefined; }
  if (PSEUDO_TAG_PATTERN.test(objective) || PSEUDO_LINE_PATTERN.test(objective)) { return undefined; }
  return { objective: objective, round: round, limit: limit };
}
