import { MobileSheetActions } from './MobileSheetActions';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, accentTint, neutralTint, neutralText } from './MobileTheme';
import { MobileScheduleClient } from './MobileScheduleClient';
import type { MobileDelivery, MobileSchedule } from './MobileScheduleClient';
import { maskedDisplay } from './MobileSecretDisplay';

function scheduleTime(value: string): string {
  const date = new Date(value);
  const pad = (n: number): string => n < 10 ? '0' + n : String(n);
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    '  ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}

@Component
export struct MobileSchedulePanel {
  @Prop session: string = '';
  @Prop host: number = -1;
  valid: () => boolean = (): boolean => false;
  private client: MobileScheduleClient | undefined = undefined;
  private serial: number = 0;
  @State private tasks: MobileSchedule[] = [];
  @State private loading: boolean = false;
  @State private failed: boolean = false;
  @State private editing: boolean = false;
  @State private taskName: string = '';
  @State private instruction: string = '';
  @State private minutes: string = '10';
  @State private opened: string = '';
  @State private historyFailed: boolean = false;
  @State private records: MobileDelivery[] = [];

  aboutToAppear(): void {
    this.client = new MobileScheduleClient(this.session, this.host, this.valid);
    this.refresh();
  }

  aboutToDisappear(): void {
    this.serial++;
    this.client = undefined;
    this.tasks = [];
    this.records = [];
    this.instruction = '';
    this.taskName = '';
  }

  private current(token: number): boolean {
    return token === this.serial && this.client !== undefined && this.valid();
  }

  private async refresh(): Promise<void> {
    if (this.loading || !this.client || !this.valid()) { return; }
    const token = ++this.serial;
    this.loading = true;
    this.opened = '';
    this.records = [];
    const list = await this.client.list();
    if (!this.current(token)) { return; }
    this.tasks = list ?? [];
    this.failed = list === undefined;
    this.loading = false;
  }

  private async toggleHistory(task: MobileSchedule): Promise<void> {
    if (this.loading || !this.client || !this.valid()) { return; }
    this.records = [];
    if (this.opened === task.id) { this.opened = ''; return; }
    this.opened = task.id;
    this.loading = true;
    const token = ++this.serial;
    const records = await this.client.history(task);
    if (!this.current(token)) { return; }
    this.historyFailed = records === undefined;
    this.records = records ?? [];
    this.loading = false;
  }

  private ready(): boolean {
    const delay: number = Number(this.minutes);
    return !!this.taskName.trim() && !!this.instruction.trim() && Number.isSafeInteger(delay) &&
      delay >= 1 && delay <= 525600;
  }

  private async apply(action: string, task?: MobileSchedule): Promise<void> {
    const client = this.client;
    if (!client || this.loading || !this.valid()) { return; }
    if (!task && (action !== 'create' || !this.editing || !this.ready())) { return; }
    const token = ++this.serial;
    this.loading = true;
    const ok: boolean = task ? await client.change(task, action) :
      await client.create(this.taskName, this.instruction, Number(this.minutes));
    if (!this.current(token)) { return; }
    this.loading = false;
    if (!ok) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_schedule_error') });
    }
    if (task || ok) {
      this.editing = false;
      if (!task) { this.taskName = ''; this.instruction = ''; this.minutes = '10'; }
      await this.refresh();
    }
  }

  private confirm(action: string, task?: MobileSchedule): void {
    if (!this.client || this.loading || !this.valid()) { return; }
    const token = this.serial;
    const remove: boolean = action === 'delete';
    const create: boolean = action === 'create';
    this.getUIContext().showAlertDialog({
      title: remove ? $r('app.string.mobile_schedule_delete_confirm') : create ?
        $r('app.string.mobile_schedule_confirm') : $r('app.string.mobile_schedule_start_confirm'),
      message: remove ? $r('app.string.mobile_schedule_delete_hint') : create ?
        $r('app.string.mobile_schedule_confirm_text') : $r('app.string.mobile_schedule_resume_hint'),
      primaryButton: { value: $r('app.string.mobile_schedule_cancel'), action: (): void => {} },
      secondaryButton: {
        value: remove ? $r('app.string.mobile_schedule_delete') : create ?
          $r('app.string.mobile_schedule_confirm') : $r('app.string.mobile_schedule_resume'),
        fontColor: remove ? Light.DANGER : Light.ACCENT,
        action: (): void => {
          if (this.current(token)) { this.apply(action, task); }
        }
      }
    });
  }

  private status(task: MobileSchedule): Resource {
    if (task.running) { return $r('app.string.mobile_schedule_running'); }
    if (task.status === 'active') { return $r('app.string.mobile_schedule_active'); }
    return task.status === 'paused' ? $r('app.string.mobile_schedule_paused') : $r('app.string.mobile_schedule_ended');
  }

  @Builder
  DeliveryList() {
    if (this.loading) {
      LoadingProgress().width(20).height(20)
    } else if (this.historyFailed || this.records.length === 0) {
      Text(this.historyFailed ? $r('app.string.mobile_schedule_history_fail') : $r('app.string.mobile_schedule_none'))
        .fontSize(13).fontColor(Light.TEXT_SECONDARY)
    } else {
      Text($r('app.string.mobile_schedule_history_hint')).fontSize(12).fontColor(Light.TEXT_SECONDARY)
      ForEach(this.records, (record: MobileDelivery) => {
        Row({ space: 8 }) {
          Text($r('app.string.mobile_schedule_delivered')).fontSize(12).fontColor(Light.SUCCESS)
          Text(scheduleTime(record.deliveredAt)).fontSize(13).fontColor(Light.TEXT)
        }
      }, (record: MobileDelivery, i: number): string => String(i) + record.deliveredAt)
    }
  }

  @Builder
  TaskCard(task: MobileSchedule) {
    Column({ space: 10 }) {
      Row({ space: 6 }) {
        Text(maskedDisplay(task.title)).fontSize(16).fontWeight(600).fontColor(Light.TEXT).layoutWeight(1)
        Text(this.status(task)).fontSize(13).fontColor(task.status === 'active' ? Light.ACCENT : Light.TEXT_SECONDARY)
      }.width('100%')
      Text(maskedDisplay(task.prompt)).fontSize(14).lineHeight(21).fontColor(Light.TEXT_SECONDARY)
        .maxLines(6).textOverflow({ overflow: TextOverflow.Ellipsis })
      Row({ space: 6 }) {
        Text(task.kind === 'after' || task.kind === 'at' ? $r('app.string.mobile_schedule_once') :
          $r('app.string.mobile_schedule_repeat')).fontColor(Light.TEXT_SECONDARY).fontSize(13)
        Text(scheduleTime(task.scheduledAt)).fontColor(Light.TEXT).fontSize(13)
      }
      Row({ space: 6 }) {
        Button(this.opened === task.id ? $r('app.string.mobile_schedule_close_history') : $r('app.string.mobile_schedule_history'))
          .backgroundColor(Color.Transparent).fontColor(Light.ACCENT).fontSize(13).height(34).padding(0)
          .onClick((): void => { this.toggleHistory(task); })
        Blank()
        if (task.status !== 'ended') {
          Button(task.status === 'active' ? $r('app.string.mobile_schedule_pause') : $r('app.string.mobile_schedule_resume'))
            .height(34).fontSize(13).fontColor(Light.ACCENT).backgroundColor(Light.ACCENT_SOFT)
            .enabled(!task.running && task.updatedAt.length > 0)
            .onClick((): void => {
              if (task.status === 'active') { this.apply('pause', task); }
              else { this.confirm('resume', task); }
            })
        }
        Button($r('app.string.mobile_schedule_delete'))
          .height(34).fontSize(13).fontColor(Light.DANGER).backgroundColor(Color.Transparent)
          .enabled(!task.running && task.updatedAt.length > 0)
          .onClick((): void => { this.confirm('delete', task); })
      }.width('100%').enabled(!this.loading)
      if (this.opened === task.id) { this.DeliveryList() }
    }
    .padding(14).width('100%').borderRadius(17).backgroundColor(Light.SURFACE_ALT)
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  Editor() {
    Column({ space: 12 }) {
      TextInput({ text: this.taskName, placeholder: $r('app.string.mobile_schedule_name') })
        .maxLength(80).fontSize(16).fontColor(Light.TEXT).backgroundColor(Light.FIELD_BG)
        .onChange((text: string): void => { this.taskName = text; })
      TextArea({ text: this.instruction, placeholder: $r('app.string.mobile_schedule_prompt') })
        .height(116).maxLength(4000).fontSize(15).fontColor(Light.TEXT).backgroundColor(Light.FIELD_BG)
        .onChange((text: string): void => { this.instruction = text; })
      Row({ space: 8 }) {
        Text($r('app.string.mobile_schedule_delay')).fontSize(15).fontColor(Light.TEXT).layoutWeight(1)
        TextInput({ text: this.minutes }).type(InputType.Number).width(100).maxLength(6).fontSize(15)
          .fontColor(Light.TEXT).backgroundColor(Light.FIELD_BG)
          .onChange((text: string): void => { this.minutes = text; })
        Text($r('app.string.mobile_schedule_minutes')).fontSize(14).fontColor(Light.TEXT_SECONDARY)
      }.width('100%')
      if (this.minutes.length > 0 && (Number(this.minutes) < 1 || Number(this.minutes) > 525600)) {
        Text($r('app.string.mobile_schedule_limit')).fontSize(13).fontColor(Light.DANGER)
      }
      Text($r('app.string.mobile_schedule_warn')).fontSize(13).lineHeight(20).fontColor(Light.TEXT_SECONDARY)
    }
    .alignItems(HorizontalAlign.Start).width('100%').enabled(!this.loading)
  }

  build() {
    Column({ space: 12 }) {
      Scroll() {
        Column({ space: 10 }) {
          if (this.editing) {
            this.Editor()
          } else if (this.failed || !this.tasks.length) {
            if (this.loading) {
              LoadingProgress().width(32).height(32)
            } else {
              SymbolGlyph($r('sys.symbol.clock')).fontSize(34).fontColor([Light.TEXT_TERTIARY])
              Text(this.failed ? $r('app.string.mobile_schedule_failed') : $r('app.string.mobile_schedule_empty'))
                .fontSize(15).fontColor(Light.TEXT_SECONDARY)
            }
          } else {
            ForEach(this.tasks, (task: MobileSchedule) => {
              this.TaskCard(task)
            }, (task: MobileSchedule): string => this.serial + ':' + task.id + ':' + task.updatedAt)
          }
        }.width('100%').padding({ top: this.editing || this.tasks.length ? 0 : 60 })
      }.layoutWeight(1).width('100%').align(Alignment.Top)
      MobileSheetActions({ actionHeight: 44 }) {
        Row({ space: 10 }) {
          Button(this.editing ? $r('app.string.mobile_schedule_cancel') : $r('app.string.mobile_schedule_retry'))
            .layoutWeight(1).height(44).fontColor(neutralText()).fontSize(15)
            .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
            .systemMaterial(actionButtonMaterial(neutralTint()))
            .onClick((): void => {
              if (this.editing) { this.editing = false; } else { this.refresh(); }
            })
          Button(this.loading ? $r('app.string.mobile_schedule_inflight') : this.editing ?
            $r('app.string.mobile_schedule_save') : $r('app.string.mobile_schedule_new'))
            .layoutWeight(2).height(44).fontColor(Color.White).fontSize(15)
            .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
            .systemMaterial(actionButtonMaterial(accentTint()))
            .enabled(this.editing ? this.ready() : !this.failed)
            .onClick((): void => {
              if (this.editing) { this.confirm('create'); } else { this.editing = true; }
            })
        }.width('100%').enabled(!this.loading)
      }
    }.width('100%').layoutWeight(1).padding({ left: 16, right: 16, bottom: 14 })
  }
}
