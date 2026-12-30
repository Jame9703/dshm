import { ToolState, TrajectoryKind } from 'appstate';
import type { TrajectoryItem } from 'appstate';
import { getArray, getBoolean, getString, isRecord, parseJson } from 'connection';
import { scheduleTime, scheduleFrequency } from './MobileSchedulePanel';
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

  build() {
    Column({ space: 8 }) {
      if (this.value.tasks.length === 0) {
        Text(this.note()).fontSize(14).fontColor(Light.TEXT_SECONDARY)
      } else {
        Text($r('app.string.schedule_receipt_snapshot')).fontSize(12).fontColor(Light.TEXT_SECONDARY)
        ForEach(this.value.tasks, (task: MobileSchedule, index: number) => {
          if (index > 0) { Divider().strokeWidth(0.5).color(Light.HAIRLINE) }
          Row({ space: 8 }) {
            Text(maskedDisplay(task.title)).fontSize(15).fontWeight(500).fontColor(Light.TEXT)
              .layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(task.status === 'paused' ? $r('app.string.schedule_receipt_paused') :
              task.status === 'ended' ? $r('app.string.schedule_receipt_ended') : $r('app.string.schedule_receipt_active'))
              .fontSize(12).fontColor(Light.TEXT_SECONDARY)
          }.width('100%')
          if (this.value.outcome !== 'list') {
            Text(maskedDisplay(task.prompt)).fontSize(14).lineHeight(21).fontColor(Light.TEXT)
              .width('100%').copyOption(CopyOptions.LocalDevice)
          }
          if (task.count > 1) {
            Text($r('app.string.mobile_schedule_total', task.count)).fontColor(Light.TEXT_SECONDARY).fontSize(12)
          }
          Row({ space: 8 }) {
            Text(scheduleFrequency(task))
              .fontSize(12).fontColor(Light.TEXT_SECONDARY)
            Text(scheduleTime(task.scheduledAt)).fontSize(13).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
            if (this.manageable) {
              Button($r('app.string.schedule_receipt_manage')).height(36).fontSize(13).fontColor(Light.ACCENT)
                .backgroundColor(Color.Transparent).padding({ left: 6, right: 6 })
                .onClick((): void => { this.onManage(task.id); })
            }
          }.width('100%')
        }, (task: MobileSchedule, index: number): string => String(index) + ':' + task.id + ':' + task.updatedAt)
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).borderRadius(16).backgroundColor(Light.SURFACE_ALT)
  }
}
