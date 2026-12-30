import { ToolState, TrajectoryKind } from 'appstate';
import type { TrajectoryItem } from 'appstate';
import { getNumber, getString, getRecord, getField, parseJson } from 'connection';
import { Light } from './MobileTheme';
import { wallpaperFill, wallpaperEdge } from './MobileWallpaper';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';
import { maskedDisplay } from './MobileSecretDisplay';

export interface GoalReading {
  phase: string;
  rounds: string;
  objective: string;
  reason: string;
}

export function toolGoalReading(item: TrajectoryItem): GoalReading | undefined {
  if (item.kind !== TrajectoryKind.TOOL || item.toolState !== ToolState.SUCCESS ||
    (item.toolName !== 'get_goal' && item.toolName !== 'create_goal' && item.toolName !== 'update_goal') ||
    item.toolOutput.length > 131072) { return undefined; }
  const data = parseJson(item.toolOutput);
  if (getField(data, 'goal') === null) { return { phase: 'empty', rounds: '', objective: '', reason: '' }; }
  const goal = getRecord(data, 'goal');
  const activation = getString(data, 'activation');
  const phase = getString(goal, 'phase') ?? '';
  const objective = getString(goal, 'objective') ?? '';
  const count = getNumber(goal, 'roundsStarted') ?? -1;
  const limit = getNumber(goal, 'maxGoalRounds') ?? 0;
  const revision = getNumber(goal, 'revision') ?? 0;
  if (!getString(goal, 'id')?.trim() || !objective.trim() || !Number.isSafeInteger(revision) || revision < 1 ||
    !Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(limit) || limit < 1 || count > limit ||
    !['active', 'paused', 'blocked', 'complete'].includes(phase) ||
    (activation !== 'armed' && activation !== 'disarmed')) { return undefined; }
  const blocker = getRecord(goal, 'blockedReason');
  const reason = getString(blocker, 'message') ?? '';
  if ((phase === 'blocked' || getField(goal, 'blockedReason') !== undefined) &&
    (!getString(blocker, 'code')?.trim() || !reason.trim())) { return undefined; }
  return { phase: phase === 'active' && activation === 'disarmed' ? 'ready' : phase,
    rounds: String(count) + '/' + String(limit), objective: objective, reason: reason };
}

function stateLabel(phase: string): Resource {
  if (phase === 'empty') { return $r('app.string.mobile_goal_none'); }
  if (phase === 'ready') { return $r('app.string.mobile_goal_ready'); }
  if (phase === 'paused') { return $r('app.string.mobile_goal_paused'); }
  if (phase === 'blocked') { return $r('app.string.mobile_goal_blocked'); }
  if (phase === 'complete') { return $r('app.string.mobile_goal_done'); }
  return $r('app.string.mobile_goal_running');
}

@Component
export struct MobileGoalReading {
  @Prop value: GoalReading;

  build() {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        Text(stateLabel(this.value.phase)).fontSize(14).fontWeight(500)
          .fontColor(this.value.phase === 'blocked' ? Light.WARNING : Light.ACCENT)
        Text(this.value.rounds).fontSize(13).fontColor(Light.TEXT_SECONDARY)
      }
      if (this.value.objective) {
        Text(maskedDisplay(this.value.objective)).fontSize(15).lineHeight(22).fontColor(Light.TEXT)
          .copyOption(CopyOptions.LocalDevice)
      }
      if (this.value.reason) {
        Text(maskedDisplay(this.value.reason)).fontSize(13).lineHeight(19).fontColor(Light.TEXT_SECONDARY)
      }
    }.alignItems(HorizontalAlign.Start).width('100%').padding({ left: 6, right: 6, bottom: 4 })
  }
}

interface GoalCommandReceipt {
  action: string;
  state: string;
  objective: string;
  count: number;
  limit: number;
  rounds: string;
  reason: string;
}

function goalActionKey(title: string): string {
  if (title === 'Goal') { return 'show'; }
  if (title === 'Goal created') { return 'created'; }
  if (title === 'Goal updated') { return 'updated'; }
  if (title === 'Goal paused') { return 'paused'; }
  if (title === 'Goal resumed') { return 'resumed'; }
  return '';
}

function goalCommandReceipt(item: TrajectoryItem): GoalCommandReceipt | undefined {
  if (item.commandName !== 'goal' || item.commandState !== 'success') { return undefined; }
  const output = (item.commandResult ?? '').trim();
  const match: RegExpExecArray | null =
    /^(Goal(?: created| updated| paused| resumed)?)\nStatus: (active|paused|blocked|complete)\n(?:Blocker: ([\s\S]*?)\n)?Objective: ([\s\S]*?)\nRounds: (\d+)\/(\d+)\nActivation: (armed|disarmed)\n\nCommands: [^\n]*$/.exec(output);
  if (match === null) { return undefined; }
  const action = goalActionKey(match[1]);
  if (!action) { return undefined; }
  const count = Number(match[5]);
  const limit = Number(match[6]);
  if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(limit) || limit < 1 || count > limit) {
    return undefined;
  }
  const objective = match[4];
  if (!objective.trim()) { return undefined; }
  let reason = '';
  if (match[3] !== undefined) {
    const blocker = match[3].trim();
    const separator = blocker.indexOf(': ');
    reason = (separator >= 0 ? blocker.slice(separator + 2) : blocker).trim();
  }
  if (match[2] === 'blocked' && !reason) { return undefined; }
  const state = match[2] === 'active' && match[7] === 'disarmed' ? 'ready' : match[2];
  return { action: action, state: state, objective: objective, count: count, limit: limit,
    rounds: String(count) + '/' + String(limit), reason: reason };
}

function goalStateDescription(state: string): ResourceStr {
  if (state === 'active') { return $r('app.string.mobile_receipt_goal_state_active'); }
  if (state === 'ready') { return $r('app.string.mobile_receipt_goal_state_ready'); }
  if (state === 'paused') { return $r('app.string.mobile_receipt_goal_state_paused'); }
  if (state === 'blocked') { return $r('app.string.mobile_receipt_goal_state_blocked'); }
  if (state === 'complete') { return $r('app.string.mobile_receipt_goal_state_complete'); }
  return '';
}

function goalActionText(action: string): ResourceStr {
  if (action === 'created') { return $r('app.string.mobile_receipt_goal_action_created'); }
  if (action === 'updated') { return $r('app.string.mobile_receipt_goal_action_updated'); }
  if (action === 'paused') { return $r('app.string.mobile_receipt_goal_action_paused'); }
  if (action === 'resumed') { return $r('app.string.mobile_receipt_goal_action_resumed'); }
  return '';
}

function goalReceiptSummary(receipt: GoalCommandReceipt): ResourceStr {
  if (receipt.action === 'created') { return $r('app.string.mobile_receipt_goal_created', receipt.rounds); }
  if (receipt.action === 'updated') { return $r('app.string.mobile_receipt_goal_updated', receipt.rounds); }
  if (receipt.action === 'paused') { return $r('app.string.mobile_receipt_goal_paused_action', receipt.rounds); }
  if (receipt.action === 'resumed') { return $r('app.string.mobile_receipt_goal_resumed', receipt.rounds); }
  if (receipt.state === 'active') { return $r('app.string.mobile_receipt_goal_show_active', receipt.rounds); }
  if (receipt.state === 'ready') { return $r('app.string.mobile_receipt_goal_show_ready', receipt.rounds); }
  if (receipt.state === 'paused') { return $r('app.string.mobile_receipt_goal_show_paused', receipt.rounds); }
  if (receipt.state === 'blocked') { return $r('app.string.mobile_receipt_goal_show_blocked', receipt.rounds); }
  if (receipt.state === 'complete') { return $r('app.string.mobile_receipt_goal_show_complete', receipt.rounds); }
  return $r('app.string.mobile_receipt_goal_done');
}

/** Only exact standard replies are translated; anything else stays a cautious generic Chinese summary. */
function planReceiptKey(item: TrajectoryItem): string {
  const text = (item.commandResult ?? '').trim();
  if (item.commandState === 'success') {
    if (text === 'Plan mode on. Use /plan off to leave.') { return 'on'; }
    if (text === 'Entering plan mode (applies from the next step). Use /plan off to leave.') { return 'entering'; }
    if (text === 'Plan mode off.') { return 'off'; }
    if (text === 'Leaving plan mode (applies from the next step).') { return 'leaving'; }
    if (text === 'Plan mode entry cancelled.') { return 'cancelled'; }
    if (text === 'Plan mode is already inactive.') { return 'inactive'; }
    return 'unknown';
  }
  if (item.commandState === 'error') {
    if (text === 'Attachments cannot accompany /plan off.') { return 'attachment'; }
    return 'failed';
  }
  return '';
}

function planSummary(item: TrajectoryItem): ResourceStr {
  if (!item.commandState) { return $r('app.string.mobile_receipt_plan_running'); }
  const key = planReceiptKey(item);
  if (key === 'on') { return $r('app.string.mobile_receipt_plan_on'); }
  if (key === 'entering') { return $r('app.string.mobile_receipt_plan_entering'); }
  if (key === 'off') { return $r('app.string.mobile_receipt_plan_off'); }
  if (key === 'leaving') { return $r('app.string.mobile_receipt_plan_leaving'); }
  if (key === 'cancelled') { return $r('app.string.mobile_receipt_plan_cancelled'); }
  if (key === 'inactive') { return $r('app.string.mobile_receipt_plan_inactive'); }
  if (key === 'attachment') { return $r('app.string.mobile_receipt_plan_attachment'); }
  if (key === 'unknown') { return $r('app.string.mobile_receipt_plan_done'); }
  return $r('app.string.mobile_receipt_plan_failed');
}

function planDetailLead(item: TrajectoryItem): ResourceStr {
  if (!item.commandState) { return $r('app.string.mobile_receipt_processing'); }
  const key = planReceiptKey(item);
  if (key === 'on') { return $r('app.string.mobile_receipt_plan_on_detail'); }
  if (key === 'entering') { return $r('app.string.mobile_receipt_plan_entering_detail'); }
  if (key === 'off') { return $r('app.string.mobile_receipt_plan_off_detail'); }
  if (key === 'leaving') { return $r('app.string.mobile_receipt_plan_leaving_detail'); }
  if (key === 'cancelled') { return $r('app.string.mobile_receipt_plan_cancelled_detail'); }
  if (key === 'inactive') { return $r('app.string.mobile_receipt_plan_inactive_detail'); }
  if (key === 'attachment') { return $r('app.string.mobile_receipt_plan_attachment_detail'); }
  if (key === 'unknown') { return $r('app.string.mobile_receipt_plan_done_detail'); }
  return $r('app.string.mobile_receipt_plan_failed_detail');
}

function goalSummary(item: TrajectoryItem): ResourceStr {
  if (!item.commandState) { return $r('app.string.mobile_receipt_goal_running'); }
  const text = (item.commandResult ?? '').trim();
  if (item.commandState === 'error') {
    if (text.startsWith('Goal editing requires a replacement objective.')) { return $r('app.string.mobile_receipt_goal_edit_failed'); }
    if (text.startsWith('A goal is already ')) { return $r('app.string.mobile_receipt_goal_exists'); }
    return $r('app.string.mobile_receipt_goal_failed');
  }
  if (text.startsWith('No goal is currently set.')) { return $r('app.string.mobile_goal_none'); }
  if (text === 'Goal cleared.' || text === 'Goal cleared') { return $r('app.string.mobile_goal_removed'); }
  if (text === 'No goal to clear.') { return $r('app.string.mobile_receipt_goal_no_clear'); }
  const receipt = goalCommandReceipt(item);
  if (receipt !== undefined) { return goalReceiptSummary(receipt); }
  return $r('app.string.mobile_receipt_goal_done');
}

function goalDetailLead(item: TrajectoryItem): ResourceStr {
  if (!item.commandState) { return $r('app.string.mobile_receipt_processing'); }
  const text = (item.commandResult ?? '').trim();
  if (item.commandState === 'error') {
    if (text.startsWith('No goal is currently set;')) { return $r('app.string.mobile_receipt_goal_missing_detail'); }
    if (text.startsWith('Goal editing requires a replacement objective.')) { return $r('app.string.mobile_receipt_goal_edit_failed_detail'); }
    if (text.startsWith('A goal is already ')) { return $r('app.string.mobile_receipt_goal_exists_detail'); }
    if (text.startsWith('The goal command is not valid for the current state.')) { return $r('app.string.mobile_receipt_goal_state_invalid_detail'); }
    if (text.startsWith('Attachments only accompany a goal objective:')) { return $r('app.string.mobile_receipt_goal_attachment_detail'); }
    return $r('app.string.mobile_receipt_goal_failed_detail');
  }
  if (text.startsWith('No goal is currently set.')) { return $r('app.string.mobile_receipt_goal_none_detail'); }
  if (text === 'Goal cleared.' || text === 'Goal cleared') { return $r('app.string.mobile_receipt_goal_cleared_detail'); }
  if (text === 'No goal to clear.') { return $r('app.string.mobile_receipt_goal_no_clear_detail'); }
  return $r('app.string.mobile_receipt_goal_done_detail');
}

/** One-line Chinese action summary. Command output never drives the current goal state or starts another action. */
function commandSummary(item: TrajectoryItem): ResourceStr {
  if (item.commandName === 'plan') { return planSummary(item); }
  if (item.commandName === 'goal') { return goalSummary(item); }
  if (!item.commandState) { return $r('app.string.mobile_receipt_running'); }
  if (item.commandState === 'error') { return $r('app.string.mobile_receipt_failed'); }
  return $r('app.string.mobile_receipt_done');
}

function commandDetailLead(item: TrajectoryItem): ResourceStr {
  if (!item.commandState) { return $r('app.string.mobile_receipt_processing'); }
  if (item.commandName === 'plan') { return planDetailLead(item); }
  if (item.commandName === 'goal') { return goalDetailLead(item); }
  if (item.commandState === 'error') { return $r('app.string.mobile_receipt_failed_detail'); }
  return $r('app.string.mobile_receipt_done_detail');
}

/** Other operations keep their own result text; plan and goal replies are always converted above. */
function commandDetailRaw(item: TrajectoryItem): string {
  if (!item.commandResult) { return ''; }
  if (item.commandName === 'plan' || item.commandName === 'goal') { return ''; }
  return maskedDisplay(item.commandResult);
}

function goalReceiptExists(item: TrajectoryItem): boolean {
  return goalCommandReceipt(item) !== undefined;
}

function goalReceiptAction(item: TrajectoryItem): string {
  const receipt = goalCommandReceipt(item);
  return receipt === undefined ? '' : receipt.action;
}

function goalReceiptState(item: TrajectoryItem): ResourceStr {
  const receipt = goalCommandReceipt(item);
  return receipt === undefined ? '' : goalStateDescription(receipt.state);
}

function goalReceiptObjective(item: TrajectoryItem): string {
  const receipt = goalCommandReceipt(item);
  return receipt === undefined ? '' : maskedDisplay(receipt.objective);
}

function goalReceiptRounds(item: TrajectoryItem): ResourceStr {
  const receipt = goalCommandReceipt(item);
  return receipt === undefined ? '' : $r('app.string.mobile_goal_progress_aria', receipt.count, receipt.limit);
}

function goalReceiptReason(item: TrajectoryItem): string {
  const receipt = goalCommandReceipt(item);
  return receipt === undefined ? '' : maskedDisplay(receipt.reason);
}

const GOAL_INPUT_PREFIX: string = '/goal';

/** Only a goal receipt whose original input is the /goal command (then whitespace or the end) echoes its input. */
function goalInputEcho(item: TrajectoryItem): string {
  if (item.commandName !== 'goal') { return ''; }
  const input: string = item.goalInput ?? '';
  return /^\/goal(?:\s|$)/.test(input) ? input : '';
}

function goalInputEchoParams(item: TrajectoryItem): string {
  const input: string = goalInputEcho(item);
  return input.length > GOAL_INPUT_PREFIX.length ?
    maskedDisplay(input.substring(GOAL_INPUT_PREFIX.length)) : '';
}

/** Popup title owned by the outer layer; the receipt component only renders summary or details. */
export function commandReceiptTitle(item: TrajectoryItem): Resource {
  if (item.commandName === 'plan') { return $r('app.string.mobile_receipt_title_plan'); }
  if (item.commandName === 'goal') { return $r('app.string.mobile_receipt_title_goal'); }
  return $r('app.string.mobile_receipt_title_other');
}

@Component
export struct MobileCommandReceipt {
  @Prop item: TrajectoryItem;
  @Prop expanded: boolean = false;
  @Prop dark: boolean = false;
  @Prop wallpaper: boolean = false;
  @Prop blurRadius: number = 0;
  @Prop bodySize: number = 15;
  @Prop family: string = '';
  toggle: () => void = (): void => {};

  @Builder
  GoalInputEcho() {
    Row() {
      Column() {
        Text() {
          Span(GOAL_INPUT_PREFIX)
            .fontWeight(FontWeight.Medium)
            .fontColor(Light.ACCENT)
            .textBackgroundStyle({ color: Light.ACCENT_SOFT, radius: 6 })
          Span(goalInputEchoParams(this.item)).fontColor(this.dark ? '#F2F2F2' : '#1E2025')
        }
        .fontFamily(this.family).fontSize(this.bodySize).lineHeight(this.bodySize + 7)
        .wordBreak(WordBreak.BREAK_ALL)
        .copyOption(CopyOptions.LocalDevice)
      }
      .alignItems(HorizontalAlign.Start)
      .padding({ left: 15, right: 15, top: 11, bottom: 11 })
      .borderRadius({ topLeft: 20, topRight: 20, bottomLeft: 20, bottomRight: 6 })
      .backgroundColor(this.wallpaper ? wallpaperFill(this.dark) : (this.dark ? '#292929' : '#F0F3F9'))
      .backdropBlur(this.blurRadius)
      .border({ width: this.wallpaper ? 0.6 : 0, color: wallpaperEdge(this.dark) })
      .constraintSize({ maxWidth: '82%' })
    }
    .width('100%').justifyContent(FlexAlign.End)
  }

  @Builder
  GoalReceiptDetails() {
    Column({ space: 6 }) {
      if (goalReceiptAction(this.item) !== 'show' && goalReceiptAction(this.item).length > 0) {
        Text(goalActionText(goalReceiptAction(this.item))).fontSize(14).fontWeight(500).fontColor(Light.TEXT)
      }
      Text(goalReceiptState(this.item)).fontSize(14).lineHeight(21).fontColor(Light.TEXT)
      Text($r('app.string.mobile_receipt_goal_objective')).fontSize(12).fontColor(Light.TEXT_TERTIARY)
      Text(goalReceiptObjective(this.item)).fontSize(15).lineHeight(22).fontColor(Light.TEXT)
        .copyOption(CopyOptions.LocalDevice)
      Text(goalReceiptRounds(this.item)).fontSize(13).lineHeight(19).fontColor(Light.TEXT_SECONDARY)
      if (goalReceiptReason(this.item).length > 0) {
        Text($r('app.string.mobile_receipt_goal_blocker')).fontSize(12).fontColor(Light.TEXT_TERTIARY)
        Text(goalReceiptReason(this.item)).fontSize(13).lineHeight(19).fontColor(Light.WARNING)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: 5 }) {
      if (this.expanded) {
        if (goalReceiptExists(this.item)) {
          this.GoalReceiptDetails()
        } else if (commandDetailRaw(this.item).length > 0) {
          Text(commandDetailRaw(this.item)).fontSize(14).lineHeight(21).fontColor(Light.TEXT_SECONDARY)
            .copyOption(CopyOptions.LocalDevice)
        } else {
          Text(commandDetailLead(this.item)).fontSize(14).lineHeight(21)
            .fontColor(this.item.commandState === 'error' ? Light.DANGER : Light.TEXT_SECONDARY)
        }
      } else {
        if (goalInputEcho(this.item).length > 0) {
          this.GoalInputEcho()
        }
        Row({ space: 7 }) {
          if (this.item.commandName === 'goal' || this.item.commandName === 'plan') {
            WebUiIcon({ glyph: this.item.commandName === 'goal' ? WebUiGlyph.GOAL : WebUiGlyph.PLAN,
              iconSize: 15, color: Light.TEXT_SECONDARY, strokeWidth: 1.15 })
          }
          Text(commandSummary(this.item)).fontSize(14).fontWeight(500)
            .fontColor(this.item.commandState === 'error' ? Light.DANGER : Light.TEXT)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
          if (this.item.commandResult || this.item.goalInput) {
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(11).fontColor([Light.TEXT_TERTIARY])
          }
        }
        .width('100%').constraintSize({ minHeight: 38 }).accessibilityGroup(true)
        .onClick((): void => { if (this.item.commandResult || this.item.goalInput) { this.toggle(); } })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
