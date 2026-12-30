import { ToolState, TrajectoryKind } from 'appstate';
import type { TrajectoryItem } from 'appstate';
import { getArray, getBoolean, getString, isRecord, parseJson } from 'connection';
import { scheduleTime } from './MobileSchedulePanel';
import { taskForSession } from './MobileScheduleClient';
import type { MobileSchedule } from './MobileScheduleClient';
import { maskedDisplay } from './MobileSecretDisplay';
import { Light } from './MobileTheme';

export interface ScheduleReceipt {
  tasks: MobileSchedule[];
  outcome: string;
}

// Historical results are display-only. Never apply an edit using a recorded version.
export function scheduleReceipt(item: TrajectoryItem, session: string): ScheduleReceipt | undefined {
  const name = item.toolName;
  if (!session || !['schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'].includes(name) ||
    item.kind !== TrajectoryKind.TOOL || item.toolState !== ToolState.SUCCESS || !item.callId ||
    item.id !== 'ev-call-' + item.callId || item.cardCall !== true || item.toolSingleText !== true ||
    item.streaming || item.toolDiffStatus === 'nested' || !item.toolCallTurn || item.toolCallTurn < 1 ||
    !Number.isSafeInteger(item.toolCallTurn) || item.toolCallTurn !== item.toolSuccessTurn ||
    item.toolArgs.length > 32768 || item.toolOutput.length > 262144) { return undefined; }
  const args = parseJson(item.toolArgs);
  const result = parseJson(item.toolOutput);
  if (!isRecord(args) || !isRecord(result)) { return undefined; }
  const code = getString(result, 'code');
  if (code) {
    if (code === 'schedule_not_found' || code === 'schedule_conflict') {
      if (!getString(args, 'id') || getString(args, 'id') !== getString(result, 'id')) { return undefined; }
    }
    return { tasks: [], outcome: code === 'schedule_not_found' ? 'missing' :
      code === 'schedule_conflict' ? 'conflict' : 'error' };
  }
  if (name === 'schedule_list') {
    const items = getArray(result, 'items');
    if (!items || items.length > 100) { return undefined; }
    const tasks: MobileSchedule[] = [];
    for (const value of items) {
      const task = taskForSession(value, session);
      if (task) { tasks.push(task); }
    }
    return { tasks: tasks, outcome: 'list' };
  }
  if (name !== 'schedule_create' && (!getString(args, 'id') ||
    getString(args, 'id') !== getString(result, 'id'))) { return undefined; }
  if (name === 'schedule_edit' && getString(args, 'action') === 'delete') {
    return getBoolean(result, 'deleted') === true ? { tasks: [], outcome: 'deleted' } : undefined;
  }
  const task = taskForSession(result, session);
  if (!task) { return undefined; }
  return { tasks: [task], outcome: 'snapshot' };
}

@Component
export struct MobileScheduleReceipt {
  @Prop value: ScheduleReceipt = { tasks: [], outcome: '' };
  @Prop manageable: boolean = false;
  onManage: (id: string) => void = (_id: string): void => {};

  private note(): Resource {
    if (this.value.outcome === 'deleted') { return $r('app.string.mobile_schedule_deleted'); }
    if (this.value.outcome === 'missing') { return $r('app.string.schedule_receipt_missing'); }
    if (this.value.outcome === 'conflict') { return $r('app.string.schedule_receipt_conflict'); }
    if (this.value.outcome === 'list') { return $r('app.string.schedule_receipt_empty'); }
    return $r('app.string.schedule_receipt_error');
  }

  private shortStatus(task: MobileSchedule): Resource {
    if (task.status === 'paused') { return $r('app.string.schedule_receipt_paused'); }
    if (task.status === 'ended') { return $r('app.string.schedule_receipt_ended'); }
    return $r('app.string.schedule_receipt_active');
  }

  build() {
    Column({ space: 8 }) {
      if (this.value.tasks.length === 0) {
        Text(this.note()).fontSize(14).fontColor(Light.TEXT_SECONDARY)
      } else {
        ForEach(this.value.tasks, (task: MobileSchedule, index: number) => {
          if (index > 0) { Divider().strokeWidth(0.5).color(Light.HAIRLINE) }
          Row({ space: 10 }) {
            Column({ space: 3 }) {
              Text(maskedDisplay(task.title)).fontSize(15).fontWeight(500).fontColor(Light.TEXT)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
              Row({ space: 8 }) {
                Text(this.shortStatus(task)).fontSize(12).fontColor(Light.TEXT_SECONDARY)
                Text(scheduleTime(task.scheduledAt)).fontSize(12).fontColor(Light.TEXT_SECONDARY)
                  .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              }.width('100%')
            }
            .layoutWeight(1).alignItems(HorizontalAlign.Start)
            if (this.manageable) {
              Button($r('app.string.schedule_receipt_manage')).height(32).fontSize(13).fontColor(Light.ACCENT)
                .backgroundColor(Color.Transparent).padding({ left: 4, right: 4 })
                .onClick((): void => { this.onManage(task.id); })
            }
          }.width('100%')
        }, (task: MobileSchedule, index: number): string => String(index) + ':' + task.id + ':' + task.updatedAt)
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).borderRadius(16).backgroundColor(Light.SURFACE_ALT)
  }
}
