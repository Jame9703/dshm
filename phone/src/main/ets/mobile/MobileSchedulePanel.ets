import { MobileSheetActions } from './MobileSheetActions';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, accentTint, neutralTint, neutralText } from './MobileTheme';
import { MobileScheduleClient } from './MobileScheduleClient';
import type { MobileDelivery, MobileSchedule } from './MobileScheduleClient';
import { maskedDisplay, needsMask } from './MobileSecretDisplay';

export function scheduleTime(value: string): string {
  const date = new Date(value);
  const pad = (n: number): string => n < 10 ? '0' + n : String(n);
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    '  ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}

@Component
export struct MobileSchedulePanel {
  @Prop session: string = '';
  @Prop host: number = -1;
  @Prop @Watch('focusChanged') focusId: string = '';
  valid: () => boolean = (): boolean => false;
  onHeight: (height: number) => void = (_height: number): void => {};
  @State private selectedTaskId: string = '';
  private client: MobileScheduleClient | undefined = undefined;
  private serial: number = 0;
  @State private tasks: MobileSchedule[] = [];
  @State private loading: boolean = false;
  @State private failed: boolean = false;
  @State private editing: boolean = false;
  @State private taskName: string = '';
  @State private instruction: string = '';
  @State private minutes: string = '10';
  @State private mode: string = 'after';
  @State private secretTitle: boolean = false;
  @State private secretPrompt: boolean = false;
  @State private opened: string = '';
  @State private historyFailed: boolean = false;
  @State private records: MobileDelivery[] = [];
  private editingTask: MobileSchedule | undefined = undefined;
  private originalTitle: string = '';
  private originalPrompt: string = '';
  private shownTitle: string = '';
  private shownPrompt: string = '';

  aboutToAppear(): void {
    this.selectedTaskId = this.focusId;
    this.client = new MobileScheduleClient(this.session, this.host, this.valid);
    this.refresh();
  }

  aboutToDisappear(): void {
    this.serial++;
    this.client = undefined;
    this.tasks = [];
    this.records = [];
    this.closeEditor();
  }

  private current(token: number): boolean {
    return token === this.serial && this.client !== undefined && this.valid();
  }

  private pinned(list: MobileSchedule[]): MobileSchedule[] {
    if (!this.selectedTaskId) { return list; }
    let index = -1;
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === this.selectedTaskId) { index = i; break; }
    }
    if (index <= 0) { return list; }
    const ordered: MobileSchedule[] = [list[index]];
    for (let i = 0; i < list.length; i++) {
      if (i !== index) { ordered.push(list[i]); }
    }
    return ordered;
  }

  private focusChanged(): void {
    this.selectedTaskId = this.focusId;
    if (!this.focusId || !this.tasks.length) { return; }
    const ordered = this.pinned(this.tasks);
    if (ordered !== this.tasks) { this.tasks = ordered; }
  }

  private async refresh(): Promise<void> {
    if (this.loading || !this.client || !this.valid()) { return; }
    const token = ++this.serial;
    this.loading = true;
    this.opened = '';
    this.records = [];
    const list = await this.client.list();
    if (!this.current(token)) { return; }
    this.tasks = list ? this.pinned(list) : [];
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

  private withheld(value: string, max: number): boolean {
    return needsMask(value) || value.length > max;
  }

  private closeEditor(): void {
    this.editing = false;
    this.editingTask = undefined;
    this.taskName = '';
    this.instruction = '';
    this.minutes = '10';
    this.mode = 'after';
    this.secretTitle = false;
    this.secretPrompt = false;
    this.originalTitle = '';
    this.originalPrompt = '';
    this.shownTitle = '';
    this.shownPrompt = '';
  }

  private startCreate(): void {
    if (this.loading || !this.valid()) { return; }
    this.closeEditor();
    this.editing = true;
  }

  private openEdit(task: MobileSchedule): void {
    if (this.loading || !this.valid() || task.status === 'ended' || task.running) { return; }
    const hideTitle = this.withheld(task.title, 80);
    const hidePrompt = this.withheld(task.prompt, 4000);
    this.editingTask = task;
    this.originalTitle = task.title;
    this.originalPrompt = task.prompt;
    this.shownTitle = hideTitle ? '' : task.title;
    this.shownPrompt = hidePrompt ? '' : task.prompt;
    this.secretTitle = hideTitle;
    this.secretPrompt = hidePrompt;
    this.taskName = this.shownTitle;
    this.instruction = this.shownPrompt;
    this.minutes = task.once ? '10' :
      (task.everyMinutes >= 1 && task.everyMinutes <= 525600 ? String(task.everyMinutes) : '10');
    this.mode = 'keep';
    this.editing = true;
    this.opened = '';
    this.records = [];
  }

  private titleValue(): string {
    if (!this.editingTask) { return this.taskName; }
    return this.taskName === this.shownTitle ? this.originalTitle : this.taskName;
  }

  private promptValue(): string {
    if (!this.editingTask) { return this.instruction; }
    return this.instruction === this.shownPrompt ? this.originalPrompt : this.instruction;
  }

  private usesMinutes(): boolean {
    return !this.editingTask || this.mode !== 'keep';
  }

  private willRepeat(): boolean {
    if (!this.editingTask) { return this.mode === 'every'; }
    return this.mode === 'keep' ? !this.editingTask.once : this.mode === 'every';
  }

  private ready(): boolean {
    if (!this.titleValue().trim() || !this.promptValue().trim()) { return false; }
    if (!this.usesMinutes()) { return this.taskName !== this.shownTitle || this.instruction !== this.shownPrompt; }
    const delay: number = Number(this.minutes);
    return Number.isSafeInteger(delay) && delay >= 1 && delay <= 525600;
  }

  private async applyChange(action: string, task: MobileSchedule): Promise<void> {
    const client = this.client;
    if (!client || this.loading || !this.valid()) { return; }
    const token = ++this.serial;
    this.loading = true;
    const ok: boolean = await client.change(task, action);
    if (!this.current(token)) { return; }
    this.loading = false;
    if (!ok) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_schedule_error') });
    }
    await this.refresh();
  }

  private async applyCreate(): Promise<void> {
    const client = this.client;
    if (!client || this.loading || !this.valid() || !this.editing || this.editingTask || !this.ready()) { return; }
    const title: string = this.titleValue();
    const prompt: string = this.promptValue();
    const minutes: number = Number(this.minutes);
    const repeat: boolean = this.mode === 'every';
    const token = ++this.serial;
    this.loading = true;
    const ok: boolean = await client.create(title, prompt, minutes, repeat);
    if (!this.current(token)) { return; }
    this.loading = false;
    if (!ok) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_schedule_error') });
    }
    if (ok) { this.selectedTaskId = client.createdId; }
    this.closeEditor();
    await this.refresh();
  }

  private async applyEdit(task: MobileSchedule): Promise<void> {
    const client = this.client;
    if (!client || this.loading || !this.valid() || !this.editing || this.editingTask !== task || !this.ready()) { return; }
    const title: string = this.titleValue();
    const prompt: string = this.promptValue();
    const minutes: number = this.usesMinutes() ? Number(this.minutes) : 1;
    const mode: string = this.mode;
    const token = ++this.serial;
    this.loading = true;
    const ok: boolean = await client.edit(task, title, prompt, minutes, mode);
    if (!this.current(token)) { return; }
    this.loading = false;
    if (!ok) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_schedule_error') });
    }
    this.closeEditor();
    await this.refresh();
  }

  private confirm(action: string, task?: MobileSchedule): void {
    if (!this.client || this.loading || !this.valid()) { return; }
    const token = this.serial;
    const remove: boolean = action === 'delete';
    const create: boolean = action === 'create';
    const edit: boolean = action === 'edit';
    const repeat: boolean = this.willRepeat();
    this.getUIContext().showAlertDialog({
      title: remove ? $r('app.string.mobile_schedule_delete_confirm') : create ?
        (repeat ? $r('app.string.mobile_schedule_repeat_confirm_title') : $r('app.string.mobile_schedule_confirm')) :
        edit ? $r('app.string.mobile_schedule_edit_confirm_title') : $r('app.string.mobile_schedule_start_confirm'),
      message: remove ? $r('app.string.mobile_schedule_delete_hint') : create ?
        (repeat ? $r('app.string.mobile_schedule_repeat_confirm_text') : $r('app.string.mobile_schedule_confirm_text')) :
        edit ? (repeat ? $r('app.string.mobile_schedule_edit_repeat_hint') : $r('app.string.mobile_schedule_edit_hint')) :
        $r('app.string.mobile_schedule_resume_hint'),
      primaryButton: { value: $r('app.string.mobile_schedule_cancel'), action: (): void => {} },
      secondaryButton: {
        value: remove ? $r('app.string.mobile_schedule_delete') : create ?
          $r('app.string.mobile_schedule_confirm') : edit ?
          $r('app.string.mobile_schedule_edit_confirm') : $r('app.string.mobile_schedule_resume'),
        fontColor: remove ? Light.DANGER : Light.ACCENT,
        action: (): void => {
          if (!this.current(token)) { return; }
          if (edit && task) { this.applyEdit(task); }
          else if (create) { this.applyCreate(); }
          else if (task) { this.applyChange(action, task); }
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
        if (record.scheduledAt !== record.deliveredAt) {
          Row({ space: 8 }) {
            Text($r('app.string.mobile_schedule_scheduled')).fontSize(12).fontColor(Light.TEXT_SECONDARY)
            Text(scheduleTime(record.scheduledAt)).fontSize(13).fontColor(Light.TEXT_SECONDARY)
          }
        }
      }, (record: MobileDelivery, i: number): string => String(i) + record.deliveredAt)
    }
  }

  @Builder
  ModeChoice(label: Resource, value: string) {
    Button(label)
      .layoutWeight(1).height(36).fontSize(13)
      .fontColor(this.mode === value ? Color.White : Light.ACCENT)
      .backgroundColor(this.mode === value ? Light.ACCENT : Light.ACCENT_SOFT)
      .onClick((): void => { this.mode = value; })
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
        Text(task.everyMinutes > 0 ? $r('app.string.mobile_schedule_every', task.everyMinutes) :
          task.once ? $r('app.string.mobile_schedule_once') : $r('app.string.mobile_schedule_repeat'))
          .fontColor(Light.TEXT_SECONDARY).fontSize(13)
        Text(scheduleTime(task.scheduledAt)).fontColor(Light.TEXT).fontSize(13).layoutWeight(1)
      }
      Row({ space: 6 }) {
        Button(this.opened === task.id ? $r('app.string.mobile_schedule_close_history') : $r('app.string.mobile_schedule_history'))
          .backgroundColor(Color.Transparent).fontColor(Light.ACCENT).fontSize(13).height(34).padding(0)
          .onClick((): void => { this.toggleHistory(task); })
        Blank()
        if (task.status !== 'ended') {
          Button($r('app.string.mobile_schedule_edit'))
            .height(34).fontSize(13).fontColor(Light.ACCENT).backgroundColor(Light.ACCENT_SOFT)
            .enabled(!task.running && task.updatedAt.length > 0)
            .onClick((): void => { this.openEdit(task); })
          Button(task.status === 'active' ? $r('app.string.mobile_schedule_pause') : $r('app.string.mobile_schedule_resume'))
            .height(34).fontSize(13).fontColor(Light.ACCENT).backgroundColor(Light.ACCENT_SOFT)
            .enabled(!task.running && task.updatedAt.length > 0)
            .onClick((): void => {
              if (task.status === 'active') { this.applyChange('pause', task); }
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
      TextInput({
        text: this.taskName,
        placeholder: this.secretTitle ? $r('app.string.mobile_schedule_secret_placeholder') :
          $r('app.string.mobile_schedule_name')
      })
        .maxLength(80).fontSize(16).fontColor(Light.TEXT).backgroundColor(Light.FIELD_BG)
        .onChange((text: string): void => { this.taskName = text; })
      TextArea({
        text: this.instruction,
        placeholder: this.secretPrompt ? $r('app.string.mobile_schedule_secret_placeholder') :
          $r('app.string.mobile_schedule_prompt')
      })
        .height(116).maxLength(4000).fontSize(15).fontColor(Light.TEXT).backgroundColor(Light.FIELD_BG)
        .onChange((text: string): void => { this.instruction = text; })
      Row({ space: 8 }) {
        if (!this.editingTask) {
          this.ModeChoice($r('app.string.mobile_schedule_once'), 'after')
          this.ModeChoice($r('app.string.mobile_schedule_repeat'), 'every')
        } else {
          this.ModeChoice($r('app.string.mobile_schedule_keep'), 'keep')
          this.ModeChoice($r('app.string.mobile_schedule_once'), 'after')
          this.ModeChoice($r('app.string.mobile_schedule_repeat'), 'every')
        }
      }.width('100%')
      if (this.usesMinutes()) {
        Row({ space: 8 }) {
          Text(this.mode === 'every' ? $r('app.string.mobile_schedule_every_label') :
            $r('app.string.mobile_schedule_delay'))
            .fontSize(15).fontColor(Light.TEXT).layoutWeight(1)
          TextInput({ text: this.minutes }).type(InputType.Number).width(100).maxLength(6).fontSize(15)
            .fontColor(Light.TEXT).backgroundColor(Light.FIELD_BG)
            .onChange((text: string): void => { this.minutes = text; })
          Text(this.mode === 'every' ? $r('app.string.mobile_schedule_unit') : $r('app.string.mobile_schedule_minutes')).fontSize(14).fontColor(Light.TEXT_SECONDARY)
        }.width('100%')
        if (this.minutes.length > 0 && (Number(this.minutes) < 1 || Number(this.minutes) > 525600)) {
          Text($r('app.string.mobile_schedule_limit')).fontSize(13).fontColor(Light.DANGER)
        }
      }
      if (this.secretTitle || this.secretPrompt) {
        Text($r('app.string.mobile_schedule_secret_hint')).fontSize(13).lineHeight(20).fontColor(Light.TEXT_SECONDARY)
      }
      if (this.willRepeat()) {
        Text($r('app.string.mobile_schedule_repeat_warn')).fontSize(13).lineHeight(20).fontColor(Light.DANGER)
      }
      if (!this.willRepeat()) {
        Text($r('app.string.mobile_schedule_warn')).fontSize(13).lineHeight(20).fontColor(Light.TEXT_SECONDARY)
      }
    }
    .alignItems(HorizontalAlign.Start).width('100%').enabled(!this.loading)
  }

  build() {
    Column({ space: 12 }) {
      Scroll() {
        Column({ space: 10 }) {
          if (this.selectedTaskId && !this.editing && !this.loading && !this.failed &&
            this.tasks.length && this.tasks[0].id !== this.selectedTaskId) {
            Text($r('app.string.mobile_schedule_gone')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
          }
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
            }, (task: MobileSchedule): string => this.serial + ':' + task.id + ':' + task.updatedAt +
              ':' + (task.once ? '1' : '0') + ':' + task.everyMinutes + ':' + task.status + ':' + (task.running ? '1' : '0'))
          }
        }.width('100%').padding({ top: this.editing || this.tasks.length ? 0 : 26 })
          .onAreaChange((_previous: Area, area: Area): void => {
            if (this.valid()) { this.onHeight(Number(area.height)); }
          })
      }.layoutWeight(1).width('100%').align(Alignment.Top)
      MobileSheetActions({ actionHeight: 44 }) {
        Row({ space: 10 }) {
          Button(this.editing ? $r('app.string.mobile_schedule_cancel') : $r('app.string.mobile_schedule_retry'))
            .layoutWeight(1).height(44).fontColor(neutralText()).fontSize(15)
            .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
            .systemMaterial(actionButtonMaterial(neutralTint()))
            .onClick((): void => {
              if (this.editing) { this.closeEditor(); } else { this.refresh(); }
            })
          Button(this.loading ? $r('app.string.mobile_schedule_inflight') : this.editing ?
            (this.editingTask ? $r('app.string.mobile_schedule_save_edit') : this.mode === 'every' ?
              $r('app.string.mobile_schedule_save_repeat') : $r('app.string.mobile_schedule_save')) :
            $r('app.string.mobile_schedule_new'))
            .layoutWeight(2).height(44).fontColor(Color.White).fontSize(15)
            .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
            .systemMaterial(actionButtonMaterial(accentTint()))
            .enabled(this.editing ? this.ready() : !this.failed)
            .onClick((): void => {
              if (!this.editing) { this.startCreate(); }
              else if (this.editingTask) { this.confirm('edit', this.editingTask); }
              else { this.confirm('create'); }
            })
        }.width('100%').enabled(!this.loading)
      }
    }.width('100%').layoutWeight(1).padding({ left: 16, right: 16, bottom: 14 })
  }
}
