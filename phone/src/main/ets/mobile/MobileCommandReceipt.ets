import { ToolState, TrajectoryKind } from 'appstate';
import type { TrajectoryItem } from 'appstate';
import { getNumber, getString, getRecord, getField, parseJson } from 'connection';
import { Light } from './MobileTheme';
import { maskedDisplay } from './MobileSecretDisplay';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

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

/** Summary only. Command output never drives the current goal state or starts another action. */
function commandSummary(item: TrajectoryItem): ResourceStr {
  if (!item.commandState) { return $r('app.string.mobile_command_running'); }
  const output = item.commandResult ?? '';
  const first = output.split('\n', 1)[0].trim();
  if (item.commandState === 'error') { return $r('app.string.mobile_command_failure'); }
  if (item.commandName === 'goal') {
    if (first === 'No goal is currently set.') { return stateLabel('empty'); }
    if (first === 'Goal cleared.' || first === 'Goal cleared') { return $r('app.string.mobile_goal_removed'); }
    const phase = /^Goal(?: created| updated| paused| resumed)?\nStatus: (active|paused|blocked|complete)\n/.exec(output);
    if (phase) {
      return stateLabel(phase[1] === 'active' && /\nActivation: disarmed\n\nCommands: /.test(output) ? 'ready' : phase[1]);
    }
  }
  return first ? maskedDisplay(first) : $r('app.string.mobile_command_success');
}

@Component
export struct MobileCommandReceipt {
  @Prop item: TrajectoryItem;
  @Prop expanded: boolean = false;
  toggle: () => void = (): void => {};

  build() {
    Column({ space: 5 }) {
      Row({ space: 7 }) {
        if (this.item.commandName === 'goal') {
          WebUiIcon({ glyph: WebUiGlyph.GOAL, iconSize: 15, color: Light.TEXT_SECONDARY, strokeWidth: 1.15 })
        }
        if (this.item.goalInput && this.item.goalInput !== '/goal' && this.item.commandState === 'success') {
          Text(maskedDisplay(this.item.goalInput)).fontSize(14).fontColor(Light.TEXT)
            .maxLines(this.expanded ? 20 : 1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
            .copyOption(CopyOptions.LocalDevice)
        } else {
          Text('/' + (this.item.commandName ?? '')).fontSize(14).fontWeight(500).fontColor(Light.TEXT)
            .maxLines(1).constraintSize({ maxWidth: '40%' }).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(commandSummary(this.item)).fontSize(14)
            .fontColor(this.item.commandState === 'error' ? Light.DANGER : Light.TEXT_SECONDARY)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        }
        if (this.item.commandResult || this.item.goalInput) {
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(11).fontColor([Light.TEXT_TERTIARY])
            .rotate({ angle: this.expanded ? 90 : 0 })
        }
      }
      .width('100%').constraintSize({ minHeight: 38 }).accessibilityGroup(true)
      .onClick((): void => { if (this.item.commandResult || this.item.goalInput) { this.toggle(); } })
      if (this.expanded) {
        if (this.item.goalInput && this.item.goalInput !== '/goal' && this.item.commandState !== 'success') {
          Text(maskedDisplay(this.item.goalInput)).fontSize(14).lineHeight(21).fontColor(Light.TEXT)
            .copyOption(CopyOptions.LocalDevice)
        }
        if (this.item.commandResult) {
          Text(maskedDisplay(this.item.commandResult)).fontSize(14).lineHeight(21).fontColor(Light.TEXT_SECONDARY)
            .copyOption(CopyOptions.LocalDevice)
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
