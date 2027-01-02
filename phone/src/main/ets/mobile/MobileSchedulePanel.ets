import { MobileSheetActions } from './MobileSheetActions';
import { curves } from '@kit.ArkUI';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, accentTint, neutralTint, neutralText } from './MobileTheme';
import { MobileScheduleClient } from './MobileScheduleClient';
import type { MobileDelivery, MobileSchedule, MobileTimingDraft } from './MobileScheduleClient';
import { SCHEDULE_PRESETS } from './MobileSchedulePresets';
import type { SchedulePreset } from './MobileSchedulePresets';
import { maskedDisplay, needsMask } from './MobileSecretDisplay';

const PAGE_LIST: string = '';
const PAGE_DETAIL: string = 'scheduleDetail';
const PAGE_EDIT: string = 'scheduleEdit';
const PAGE_NEW: string = 'scheduleNew';
const PAGE_HISTORY: string = 'scheduleHistory';
const UNDO_WINDOW_MS: number = 8000;

/** Device IANA zone with a safe UTC fallback. */
function scheduleDeviceZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone.length > 0 ? zone : 'UTC';
  } catch (_err) {
    return 'UTC';
  }
}

function scheduleFormatMoment(ms: number): string {
  const date = new Date(ms);
  const pad = (n: number): string => n < 10 ? '0' + n : String(n);
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    '  ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}

function scheduleWeekdayDays(mask: number): number[] {
  const days: number[] = [];
  for (let day = 1; day <= 7; day++) {
    if ((mask & (1 << (day - 1))) !== 0) { days.push(day); }
  }
  return days;
}

function scheduleWeekdayMaskOf(days: number[] | undefined): number {
  let mask = 0;
  if (days === undefined) { return mask; }
  for (const day of days) {
    if (Number.isSafeInteger(day) && day >= 1 && day <= 7) { mask = mask | (1 << (day - 1)); }
  }
  return mask;
}

function scheduleWeekdayValue(mask: number): string {
  const names: string[] = ['一', '二', '三', '四', '五', '六', '日'];
  const picked: string[] = [];
  for (let day = 1; day <= 7; day++) {
    if ((mask & (1 << (day - 1))) !== 0) { picked.push(names[day - 1]); }
  }
  return picked.join(',');
}

/** Next-run preview computed locally for guided drafts; non-local zones show wall time plus zone. */
function schedulePreview(mode: string, minutes: number, date: string, clock: string,
  zone: string, mask: number, localZone: string): string {
  const zoneText = zone.length > 0 ? zone : localZone;
  if (mode === 'after' || mode === 'every') {
    if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 525600) { return ''; }
    const text = scheduleFormatMoment(Date.now() + minutes * 60000);
    return mode === 'every' ? '约 ' + text : text;
  }
  const parts = clock.split(':');
  if (parts.length !== 2) { return ''; }
  const hour = Number(parts[0]);
  const minute = Number(parts[1]);
  if (!Number.isSafeInteger(hour) || !Number.isSafeInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return '';
  }
  const local = zoneText.length === 0 || zoneText === localZone;
  if (mode === 'at') {
    const ymd = date.split('-');
    if (ymd.length !== 3) { return ''; }
    if (!local) { return date + ' ' + clock + ' (' + zoneText + ')'; }
    const target = new Date(Number(ymd[0]), Number(ymd[1]) - 1, Number(ymd[2]), hour, minute, 0, 0);
    if (!Number.isFinite(target.getTime())) { return ''; }
    return scheduleFormatMoment(target.getTime()) + ' (' + zoneText + ')';
  }
  if (mode === 'daily') {
    if (!local) { return clock + ' (' + zoneText + ')'; }
    const now = new Date();
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
    if (target.getTime() <= now.getTime()) { target.setDate(target.getDate() + 1); }
    return scheduleFormatMoment(target.getTime()) + ' (' + zoneText + ')';
  }
  if (mode === 'weekly') {
    if (mask === 0) { return ''; }
    if (!local) { return '周' + scheduleWeekdayValue(mask) + ' ' + clock + ' (' + zoneText + ')'; }
    const now = new Date();
    for (let offset = 0; offset < 8; offset++) {
      const candidate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, hour, minute, 0, 0);
      const isoDay = candidate.getDay() === 0 ? 7 : candidate.getDay();
      if ((mask & (1 << (isoDay - 1))) === 0) { continue; }
      if (candidate.getTime() > now.getTime()) {
        return scheduleFormatMoment(candidate.getTime()) + ' (' + zoneText + ')';
      }
    }
    return '';
  }
  return '';
}

export function scheduleTime(value: string): string {
  const date = new Date(value);
  const pad = (n: number): string => n < 10 ? '0' + n : String(n);
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    '  ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}

export function scheduleFrequency(task: MobileSchedule): Resource {
  if (task.once) { return $r('app.string.mobile_schedule_once'); }
  if (task.everyMinutes > 0) { return $r('app.string.mobile_schedule_every', task.everyMinutes); }
  if (!task.simple) { return $r('app.string.mobile_schedule_repeat'); }
  switch (task.frequency) {
    case 'MINUTELY': return $r('app.string.mobile_schedule_per_minute', task.interval);
    case 'HOURLY': return $r('app.string.mobile_schedule_per_hour', task.interval);
    case 'DAILY': return $r('app.string.mobile_schedule_per_day', task.interval);
    case 'WEEKLY': return $r('app.string.mobile_schedule_per_week', task.interval);
    case 'MONTHLY': return $r('app.string.mobile_schedule_per_month', task.interval);
    case 'YEARLY': return $r('app.string.mobile_schedule_per_year', task.interval);
    default: return $r('app.string.mobile_schedule_repeat');
  }
}

@Component
export struct MobileSchedulePanel {
  @Prop session: string = '';
  @Prop @Watch('onVisibility') foreground: boolean = true;
  @Prop host: number = -1;
  @Prop @Watch('focusChanged') focusId: string = '';
  @Link @Watch('onPageChanged') page: string;
  valid: () => boolean = (): boolean => false;
  onHeight: (height: number) => void = (_height: number): void => {};
  onOpenSession: (sessionId: string) => void = (_sessionId: string): void => {};
  private unsubscribe?: () => void;
  private refreshTimer: number = -1;
  private exit1Timer: number = -1;
  private exit2Timer: number = -1;
  private enter1Timer: number = -1;
  private enter2Timer: number = -1;
  private dirty: boolean = false;
  private client: MobileScheduleClient | undefined = undefined;
  private serial: number = 0;
  private loadingKind: string = '';
  private lastResolved: string = '';
  private navigated: boolean = false;
  private heights: Map<string, number> = new Map<string, number>();
  @State private selectedTaskId: string = '';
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
  @State private l1Content: string = '';
  @State private l1Active: boolean = false;
  @State private l2Content: string = '';
  @State private l2Active: boolean = false;
  @State private startDate: string = '';
  @State private startTime: string = '09:00';
  @State private timeZone: string = '';
  @State private weekdayMask: number = 0;
  @State private scope: string = 'session';
  @State private globalFilter: string = 'all';
  @State private targetKind: string = 'session';
  @State private deliveryLimitSeconds: number = -1;
  @State private undoId: string = '';
  @State private undoTitle: string = '';
  private undoTimer: number = -1;
  private undoSnapshot: MobileSchedule | undefined = undefined;
  private editingTask: MobileSchedule | undefined = undefined;
  private originalTitle: string = '';
  private originalPrompt: string = '';
  private shownTitle: string = '';
  private shownPrompt: string = '';

  aboutToAppear(): void {
    this.selectedTaskId = this.focusId;
    if (!this.timeZone) { this.timeZone = scheduleDeviceZone(); }
    if (!this.startDate) { this.startDate = this.todayValue(); }
    this.client = new MobileScheduleClient(this.session, this.host, this.valid);
    this.unsubscribe = this.client.watch((): void => { this.requestRefresh(); });
    this.lastResolved = this.normalizePage(this.page);
    this.navigated = false;
    this.applyNavigation(this.page);
    this.refresh();
  }

  private todayValue(): string {
    const now = new Date();
    const month = now.getMonth() + 1;
    const day = now.getDate();
    return now.getFullYear() + '-' + (month < 10 ? '0' + month : String(month)) + '-' +
      (day < 10 ? '0' + day : String(day));
  }

  aboutToDisappear(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.cancelRefresh();
    if (this.undoTimer >= 0) { clearTimeout(this.undoTimer); this.undoTimer = -1; }
    this.clearUndo();
    if (this.exit1Timer >= 0) { clearTimeout(this.exit1Timer); this.exit1Timer = -1; }
    if (this.exit2Timer >= 0) { clearTimeout(this.exit2Timer); this.exit2Timer = -1; }
    if (this.enter1Timer >= 0) { clearTimeout(this.enter1Timer); this.enter1Timer = -1; }
    if (this.enter2Timer >= 0) { clearTimeout(this.enter2Timer); this.enter2Timer = -1; }
    this.dirty = false;
    this.serial++;
    this.loading = false;
    this.loadingKind = '';
    this.client = undefined;
    this.tasks = [];
    this.records = [];
    this.opened = '';
    this.historyFailed = false;
    this.l1Content = '';
    this.l1Active = false;
    this.l2Content = '';
    this.l2Active = false;
    this.resetEditorFields();
    this.heights.clear();
  }

  private normalizePage(raw: string): string {
    if (raw === PAGE_DETAIL || raw === PAGE_EDIT || raw === PAGE_NEW || raw === PAGE_HISTORY) { return raw; }
    return PAGE_LIST;
  }

  private onPageChanged(): void {
    this.applyNavigation(this.page);
  }

  private applyNavigation(raw: string): void {
    const target = this.normalizePage(raw);
    const from = this.lastResolved;
    // 外壳把 page 置空表示离开子页或收起面板，不得回写已关闭的父页；逐级返回由 panelBackStep 负责。
    if (raw !== target && raw !== PAGE_LIST && this.page !== target) { this.page = target; }
    if (this.navigated && target === from) { return; }
    this.navigated = true;
    this.lastResolved = target;
    this.enterResolved(target, from);
  }

  private enterResolved(target: string, from: string): void {
    if (from === PAGE_EDIT && target !== PAGE_EDIT) { this.editing = false; }
    if (from === PAGE_NEW && target !== PAGE_NEW) {
      this.editing = false;
      if (target !== PAGE_LIST) { this.resetEditorFields(); }
    }
    if (target !== PAGE_HISTORY) { this.cancelHistoryLoad(); }
    if (target === PAGE_LIST) {
      this.hideLayer2();
      this.hideLayer1();
    } else if (target === PAGE_DETAIL) {
      this.hideLayer2();
      this.showLayer1(PAGE_DETAIL);
      if (!this.selectedTaskId && this.tasks.length > 0) { this.selectedTaskId = this.tasks[0].id; }
    } else if (target === PAGE_NEW) {
      this.hideLayer2();
      if (!this.editing || this.editingTask !== undefined) {
        this.resetEditorFields();
        this.editing = true;
      }
      this.showLayer1(PAGE_NEW);
    } else if (target === PAGE_EDIT) {
      if (this.editingTask === undefined) {
        const task = this.selectedTask();
        if (!task || !this.beginEdit(task)) {
          this.lastResolved = PAGE_DETAIL;
          if (this.page !== PAGE_DETAIL) { this.page = PAGE_DETAIL; }
          this.enterResolved(PAGE_DETAIL, target);
          return;
        }
      } else {
        this.editing = true;
      }
      this.showLayer2(PAGE_EDIT);
    } else if (target === PAGE_HISTORY) {
      const task = this.selectedTask();
      if (!task) {
        this.lastResolved = PAGE_DETAIL;
        if (this.page !== PAGE_DETAIL) { this.page = PAGE_DETAIL; }
        this.enterResolved(PAGE_DETAIL, target);
        return;
      }
      this.opened = task.id;
      this.records = [];
      this.historyFailed = false;
      this.showLayer2(PAGE_HISTORY);
      if (this.loading) { this.dirty = true; } else { this.loadHistory(); }
    }
    this.reportCachedHeight(target);
  }

  private showLayer1(content: string): void {
    if (this.enter1Timer >= 0) { clearTimeout(this.enter1Timer); this.enter1Timer = -1; }
    if (this.exit1Timer >= 0) { clearTimeout(this.exit1Timer); this.exit1Timer = -1; }
    if (this.l1Content === content) {
      this.l1Active = true;
      return;
    }
    if (this.l1Active) {
      this.l1Content = content;
      this.l1Active = true;
      return;
    }
    this.l1Content = content;
    this.l1Active = false;
    this.enter1Timer = setTimeout((): void => {
      this.enter1Timer = -1;
      if (this.l1Content === content &&
        (this.lastResolved === content || (content === PAGE_DETAIL &&
          (this.lastResolved === PAGE_EDIT || this.lastResolved === PAGE_HISTORY)))) {
        this.l1Active = true;
      }
    }, 16);
  }

  private hideLayer1(): void {
    if (this.enter1Timer >= 0) { clearTimeout(this.enter1Timer); this.enter1Timer = -1; }
    if (this.exit1Timer >= 0) { clearTimeout(this.exit1Timer); this.exit1Timer = -1; }
    if (this.l1Content.length === 0) { this.l1Active = false; return; }
    this.l1Active = false;
    const content = this.l1Content;
    this.exit1Timer = setTimeout((): void => {
      this.exit1Timer = -1;
      if (!this.l1Active && this.l1Content === content) {
        this.l1Content = '';
        this.cleanupLayer1(content);
      }
    }, 420);
  }

  private cleanupLayer1(content: string): void {
    if (content === PAGE_NEW && this.lastResolved !== PAGE_NEW) {
      this.resetEditorFields();
      if (this.dirty) { this.requestRefresh(); }
    }
  }

  private showLayer2(content: string): void {
    if (this.enter2Timer >= 0) { clearTimeout(this.enter2Timer); this.enter2Timer = -1; }
    if (this.exit2Timer >= 0) { clearTimeout(this.exit2Timer); this.exit2Timer = -1; }
    if (this.l2Content === content) {
      this.l2Active = true;
      return;
    }
    if (this.l2Active) {
      const previous = this.l2Content;
      this.l2Content = content;
      this.l2Active = true;
      if (previous.length > 0) { this.cleanupLayer2(previous); }
      return;
    }
    if (this.l2Content.length > 0) {
      const previous = this.l2Content;
      this.l2Content = content;
      this.l2Active = false;
      this.cleanupLayer2(previous);
    } else {
      this.l2Content = content;
      this.l2Active = false;
    }
    this.enter2Timer = setTimeout((): void => {
      this.enter2Timer = -1;
      if (this.l2Content === content && this.lastResolved === content) {
        this.l2Active = true;
      }
    }, 16);
  }

  private hideLayer2(): void {
    if (this.enter2Timer >= 0) { clearTimeout(this.enter2Timer); this.enter2Timer = -1; }
    if (this.exit2Timer >= 0) { clearTimeout(this.exit2Timer); this.exit2Timer = -1; }
    if (this.l2Content.length === 0) { this.l2Active = false; return; }
    this.l2Active = false;
    const content = this.l2Content;
    this.exit2Timer = setTimeout((): void => {
      this.exit2Timer = -1;
      if (!this.l2Active && this.l2Content === content) {
        this.l2Content = '';
        this.cleanupLayer2(content);
      }
    }, 420);
  }

  private cleanupLayer2(content: string): void {
    if (content === PAGE_HISTORY) {
      if (this.lastResolved !== PAGE_HISTORY) {
        this.opened = '';
        this.records = [];
        this.historyFailed = false;
      }
    } else if (content === PAGE_EDIT) {
      if (!this.editing && this.lastResolved !== PAGE_EDIT) {
        this.resetEditorFields();
        if (this.dirty) { this.requestRefresh(); }
      }
    }
  }

  private measure(pageKey: string, area: Area): void {
    const height = Number(area.height);
    if (!this.valid() || height <= 0) { return; }
    this.heights.set(pageKey, height);
    if (this.lastResolved !== pageKey || this.page !== pageKey) { return; }
    this.onHeight(height);
  }

  private reportCachedHeight(pageKey: string): void {
    if (!this.valid()) { return; }
    const height = this.heights.get(pageKey);
    if (height !== undefined && height > 0 && this.lastResolved === pageKey && this.page === pageKey) {
      this.onHeight(height);
    }
  }

  private selectedTask(): MobileSchedule | undefined {
    for (let i = 0; i < this.tasks.length; i++) {
      if (this.tasks[i].id === this.selectedTaskId) { return this.tasks[i]; }
    }
    return undefined;
  }

  private selectedTasks(): MobileSchedule[] {
    const task = this.selectedTask();
    return task ? [task] : [];
  }

  private selectedTitle(): string {
    const task = this.selectedTask();
    return task ? maskedDisplay(task.title) : '';
  }

  private taskKey(task: MobileSchedule): string {
    return this.serial + ':' + task.id + ':' + task.updatedAt +
      ':' + (task.once ? '1' : '0') + ':' + task.everyMinutes + ':' + task.status +
      ':' + (task.running ? '1' : '0') + ':' + task.scheduledAt + ':' + task.lastDeliveredAt;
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

  private cancelRefresh(): void {
    if (this.refreshTimer >= 0) { clearTimeout(this.refreshTimer); this.refreshTimer = -1; }
  }

  private cancelHistoryLoad(): void {
    if (this.loadingKind === 'history') {
      this.serial++;
      this.loading = false;
      this.loadingKind = '';
    }
  }

  private onVisibility(): void {
    if (this.foreground) { this.requestRefresh(); }
    else { this.cancelRefresh(); }
  }

  private requestRefresh(): void {
    if (!this.client) { return; }
    this.dirty = true;
    if (!this.foreground || this.refreshTimer >= 0 || this.loading || this.editing || !this.valid()) { return; }
    this.refreshTimer = setTimeout((): void => {
      this.refreshTimer = -1;
      if (this.foreground && this.dirty) { this.refresh(); }
    }, 180);
  }

  private async refresh(): Promise<void> {
    const client = this.client;
    if (this.loading || this.editing || !client || !this.valid()) { return; }
    this.cancelRefresh();
    this.dirty = false;
    const token = ++this.serial;
    const globalView = this.scope === 'all';
    const historyId = this.lastResolved === PAGE_HISTORY ? this.selectedTaskId : '';
    this.loading = true;
    this.loadingKind = 'list';
    const list = globalView ? await client.listAll(this.globalFilter) : await client.list();
    if (!this.current(token)) { return; }
    let records: MobileDelivery[] | undefined = undefined;
    if (list && historyId) {
      const target = list.find((row: MobileSchedule): boolean => row.id === historyId);
      if (target) { records = globalView ? await client.historyAll(target) : await client.history(target); }
    }
    if (!this.current(token)) { return; }
    this.loading = false;
    this.loadingKind = '';
    this.tasks = list ? this.pinned(list) : [];
    this.failed = list === undefined;
    if (historyId && this.lastResolved === PAGE_HISTORY && this.opened === historyId) {
      this.records = records ?? [];
      this.historyFailed = records === undefined;
    }
    this.reconcileAfterLoad();
    if (this.dirty) { this.requestRefresh(); }
  }

  private reconcileAfterLoad(): void {
    const from = this.lastResolved;
    if (from !== PAGE_DETAIL && from !== PAGE_HISTORY) { return; }
    if (this.selectedTaskId && this.selectedTask() === undefined) {
      this.lastResolved = PAGE_LIST;
      this.navigated = true;
      if (this.page !== PAGE_LIST) { this.page = PAGE_LIST; }
      this.enterResolved(PAGE_LIST, from);
      return;
    }
    if (!this.selectedTaskId && this.tasks.length > 0) {
      this.selectedTaskId = this.tasks[0].id;
      if (from === PAGE_HISTORY) {
        this.opened = this.selectedTaskId;
        this.records = [];
        this.historyFailed = false;
        if (!this.loading) { this.loadHistory(); }
      }
    }
  }

  private async loadHistory(): Promise<void> {
    const client = this.client;
    if (!client || this.loading || !this.valid() || this.lastResolved !== PAGE_HISTORY) { return; }
    const task = this.selectedTask();
    if (!task) { return; }
    this.cancelRefresh();
    this.dirty = false;
    const token = ++this.serial;
    this.loading = true;
    this.loadingKind = 'history';
    this.historyFailed = false;
    const records = this.scope === 'all' ? await client.historyAll(task) : await client.history(task);
    if (!this.current(token)) { return; }
    this.loading = false;
    this.loadingKind = '';
    if (this.lastResolved === PAGE_HISTORY && this.opened === task.id) {
      this.records = records ?? [];
      this.historyFailed = records === undefined;
    }
    if (this.dirty) { this.requestRefresh(); }
  }

  private retryHistory(): void {
    if (this.loading || !this.valid() || this.lastResolved !== PAGE_HISTORY) { return; }
    this.loadHistory();
  }

  private withheld(value: string, max: number): boolean {
    return needsMask(value) || value.length > max;
  }

  private resetEditorFields(): void {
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
    this.startDate = this.todayValue();
    this.startTime = '09:00';
    this.timeZone = scheduleDeviceZone();
    this.weekdayMask = 0;
    this.targetKind = 'session';
  }

  private closeEditor(): void {
    this.resetEditorFields();
    if (this.dirty) { this.requestRefresh(); }
  }

  private startCreate(): void {
    if (this.loading || !this.valid()) { return; }
    this.resetEditorFields();
    this.editing = true;
    this.page = PAGE_NEW;
  }

  private beginEdit(task: MobileSchedule): boolean {
    if (this.loading || !this.valid() || task.status === 'ended' || task.running) { return false; }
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
    this.timeZone = typeof task.timeZone === 'string' && task.timeZone.length > 0 ? task.timeZone : scheduleDeviceZone();
    this.startTime = typeof task.clock === 'string' && task.clock.length > 0 ? task.clock : '09:00';
    this.weekdayMask = scheduleWeekdayMaskOf(task.weekdays);
    const when = new Date(task.scheduledAt);
    if (Number.isFinite(when.getTime())) {
      const month = when.getMonth() + 1;
      const day = when.getDate();
      this.startDate = when.getFullYear() + '-' + (month < 10 ? '0' + month : String(month)) + '-' +
        (day < 10 ? '0' + day : String(day));
      if (typeof task.clock !== 'string' || task.clock.length === 0) {
        const hour = when.getHours();
        const minute = when.getMinutes();
        this.startTime = (hour < 10 ? '0' + hour : String(hour)) + ':' + (minute < 10 ? '0' + minute : String(minute));
      }
    } else {
      this.startDate = this.todayValue();
    }
    this.editing = true;
    this.opened = '';
    this.records = [];
    this.historyFailed = false;
    return true;
  }

  private openDetail(task: MobileSchedule): void {
    if (this.loading || !this.valid()) { return; }
    this.selectedTaskId = task.id;
    this.page = PAGE_DETAIL;
  }

  private openEdit(task: MobileSchedule): void {
    if (this.loading || !this.valid()) { return; }
    this.resetEditorFields();
    if (!this.beginEdit(task)) { return; }
    this.page = PAGE_EDIT;
  }

  private openHistory(task: MobileSchedule): void {
    if (this.loading || !this.valid()) { return; }
    this.selectedTaskId = task.id;
    this.page = PAGE_HISTORY;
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
    const mode = this.mode;
    if (mode === 'at' || mode === 'daily' || mode === 'weekly') { return false; }
    return !this.editingTask || mode !== 'keep';
  }

  private willRepeat(): boolean {
    const mode = this.mode;
    if (mode === 'daily' || mode === 'weekly') { return true; }
    if (!this.editingTask) { return mode === 'every'; }
    return mode === 'keep' ? !this.editingTask.once : mode === 'every';
  }

  private guidedTiming(): boolean {
    const mode = this.mode;
    return mode === 'at' || mode === 'daily' || mode === 'weekly';
  }

  private validClock(): boolean {
    return /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(this.startTime.trim());
  }

  private ready(): boolean {
    if (!this.titleValue().trim() || !this.promptValue().trim()) { return false; }
    if (this.guidedTiming()) {
      const zone = this.timeZone.trim();
      if (zone.length === 0 || !this.validClock()) { return false; }
      if (this.mode === 'at') { return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(this.startDate.trim()); }
      if (this.mode === 'weekly') { return this.weekdayMask !== 0; }
      return true;
    }
    if (!this.usesMinutes()) { return this.taskName !== this.shownTitle || this.instruction !== this.shownPrompt; }
    const delay: number = Number(this.minutes);
    return Number.isSafeInteger(delay) && delay >= 1 && delay <= 525600;
  }

  private timingDraft(): MobileTimingDraft {
    if (this.mode === 'after' || this.mode === 'every') {
      return { kind: this.mode, minutes: Number(this.minutes) };
    }
    return {
      kind: this.mode,
      date: this.startDate.trim(),
      time: this.startTime.trim(),
      timeZone: this.timeZone.trim(),
      weekdays: scheduleWeekdayDays(this.weekdayMask)
    };
  }

  private editorPreview(): string {
    if (this.editingTask !== undefined && this.mode === 'keep') {
      const at = this.editingTask.scheduledAt;
      return Number.isFinite(Date.parse(at)) ? scheduleFormatMoment(Date.parse(at)) : '';
    }
    return schedulePreview(this.mode, Number(this.minutes), this.startDate.trim(), this.startTime.trim(),
      this.timeZone.trim(), this.weekdayMask, scheduleDeviceZone());
  }

  private targetChoices(): string[] {
    return ['session', 'new_once', 'new'];
  }

  private async applyChange(action: string, task: MobileSchedule): Promise<void> {
    const client = this.client;
    if (!client || this.loading || !this.valid()) { return; }
    const token = ++this.serial;
    this.loading = true;
    this.loadingKind = 'write';
    const ok: boolean = await client.change(task, action);
    if (!this.current(token)) { return; }
    this.loading = false;
    this.loadingKind = '';
    if (!ok) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_schedule_error') });
    } else if (action === 'delete') {
      this.selectedTaskId = '';
      this.opened = '';
      this.records = [];
      this.historyFailed = false;
      if (this.page !== PAGE_LIST) { this.page = PAGE_LIST; }
      this.armUndo(task);
    }
    await this.refresh();
  }

  private async applyCreate(): Promise<void> {
    const client = this.client;
    if (!client || this.loading || !this.valid() || !this.editing || this.editingTask ||
      !this.ready() || this.page !== PAGE_NEW) { return; }
    const title: string = this.titleValue();
    const prompt: string = this.promptValue();
    const minutes: number = Number(this.minutes);
    const repeat: boolean = this.mode === 'every';
    const targetKind: string = this.scope === 'all' ? this.targetKind : 'session';
    const timed: boolean = this.guidedTiming() || targetKind !== 'session';
    const token = ++this.serial;
    this.loading = true;
    this.loadingKind = 'write';
    let ok: boolean = false;
    if (timed) {
      ok = await client.createTimed(title, prompt, this.timingDraft(), targetKind);
    } else {
      ok = await client.create(title, prompt, minutes, repeat);
    }
    if (!this.current(token)) { return; }
    this.loading = false;
    this.loadingKind = '';
    if (!ok) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_schedule_error') });
    } else {
      this.selectedTaskId = client.createdId;
    }
    this.editing = false;
    const target = ok ? PAGE_DETAIL : PAGE_LIST;
    if (this.page !== target) { this.page = target; }
    if (ok) { this.resetEditorFields(); }
    await this.refresh();
  }

  private async applyEdit(task: MobileSchedule): Promise<void> {
    const client = this.client;
    if (!client || this.loading || !this.valid() || !this.editing || this.editingTask !== task ||
      !this.ready() || this.page !== PAGE_EDIT) { return; }
    const title: string = this.titleValue();
    const prompt: string = this.promptValue();
    const minutes: number = this.usesMinutes() ? Number(this.minutes) : 1;
    const mode: string = this.mode;
    const token = ++this.serial;
    this.loading = true;
    this.loadingKind = 'write';
    let ok: boolean = false;
    if (this.guidedTiming()) {
      ok = await client.editTimed(task, title, prompt, this.timingDraft());
    } else {
      ok = await client.edit(task, title, prompt, minutes, mode);
    }
    if (!this.current(token)) { return; }
    this.loading = false;
    this.loadingKind = '';
    if (!ok) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_schedule_error') });
    }
    this.editing = false;
    if (this.page !== PAGE_DETAIL) { this.page = PAGE_DETAIL; }
    await this.refresh();
  }

  /** Open the delivery target session (from a manager row or a delivery record). */
  private openTarget(sessionId: string): void {
    if (!sessionId || sessionId.length === 0) { return; }
    this.onOpenSession(sessionId);
  }

  private async runNow(task: MobileSchedule): Promise<void> {
    const client = this.client;
    if (!client || this.loading || !this.valid()) { return; }
    const token = ++this.serial;
    this.loading = true;
    this.loadingKind = 'write';
    const outcome = await client.run(task);
    if (!this.current(token)) { return; }
    this.loading = false;
    this.loadingKind = '';
    this.getUIContext().getPromptAction().showToast({
      message: outcome === 'queued' ? $r('app.string.mobile_schedule_run_queued') :
        outcome === 'pending' ? $r('app.string.mobile_schedule_run_pending') :
          $r('app.string.mobile_schedule_run_failed')
    });
    await this.refresh();
  }

  private clearEndedDialog(): void {
    if (!this.client || this.loading || !this.valid()) { return; }
    const token = this.serial;
    this.getUIContext().showAlertDialog({
      title: $r('app.string.mobile_schedule_clear_confirm_title'),
      message: $r('app.string.mobile_schedule_clear_confirm_text'),
      primaryButton: { value: $r('app.string.mobile_schedule_cancel'), action: (): void => {} },
      secondaryButton: {
        value: $r('app.string.mobile_schedule_clear_ended'),
        fontColor: Light.DANGER,
        action: (): void => {
          if (!this.current(token)) { return; }
          this.applyClearEnded();
        }
      }
    });
  }

  private async applyClearEnded(): Promise<void> {
    const client = this.client;
    if (!client || this.loading || !this.valid()) { return; }
    const token = ++this.serial;
    this.loading = true;
    this.loadingKind = 'write';
    const count = await client.deleteInactive();
    if (!this.current(token)) { return; }
    this.loading = false;
    this.loadingKind = '';
    if (count === undefined) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_schedule_clear_failed') });
    } else {
      this.selectedTaskId = '';
      this.opened = '';
      this.records = [];
      this.historyFailed = false;
      if (this.page !== PAGE_LIST) { this.page = PAGE_LIST; }
      this.getUIContext().getPromptAction().showToast({
        message: $r('app.string.mobile_schedule_cleared', count)
      });
    }
    await this.refresh();
  }

  private clearUndo(): void {
    this.undoSnapshot = undefined;
    this.undoId = '';
    this.undoTitle = '';
  }

  private dismissUndo(): void {
    if (this.undoTimer >= 0) { clearTimeout(this.undoTimer); this.undoTimer = -1; }
    this.clearUndo();
  }

  private armUndo(task: MobileSchedule): void {
    if (this.undoTimer >= 0) { clearTimeout(this.undoTimer); this.undoTimer = -1; }
    this.undoSnapshot = task;
    this.undoId = task.id;
    this.undoTitle = maskedDisplay(task.title);
    this.undoTimer = setTimeout((): void => {
      this.undoTimer = -1;
      this.clearUndo();
    }, UNDO_WINDOW_MS);
  }

  private restoreDraft(task: MobileSchedule): MobileTimingDraft {
    const kind = task.kind;
    const zone = typeof task.timeZone === 'string' && task.timeZone.length > 0 ? task.timeZone : scheduleDeviceZone();
    if (kind === 'every') {
      const everySeconds = typeof task.everySeconds === 'number' ? task.everySeconds : 0;
      const minutes = everySeconds > 0 ? Math.round(everySeconds / 60) : task.everyMinutes;
      return { kind: 'every', minutes: minutes };
    }
    if (kind === 'daily' && typeof task.clock === 'string' && task.clock.length > 0) {
      return { kind: 'daily', time: task.clock, timeZone: zone };
    }
    if (kind === 'weekly' && typeof task.clock === 'string' && task.clock.length > 0 &&
      Array.isArray(task.weekdays) && task.weekdays.length > 0) {
      return { kind: 'weekly', time: task.clock, timeZone: zone, weekdays: task.weekdays };
    }
    if (kind === 'cron' && typeof task.cronExpression === 'string' && task.cronExpression.length > 0) {
      return { kind: 'cron', expression: task.cronExpression, timeZone: zone };
    }
    if (kind === 'rrule' && typeof task.rruleText === 'string' && task.rruleText.length > 0) {
      return { kind: 'rrule', rrule: task.rruleText };
    }
    const when = new Date(Date.parse(task.scheduledAt));
    if (Number.isFinite(when.getTime())) {
      const month = when.getMonth() + 1;
      const day = when.getDate();
      const hour = when.getHours();
      const minute = when.getMinutes();
      const date = when.getFullYear() + '-' + (month < 10 ? '0' + month : String(month)) + '-' +
        (day < 10 ? '0' + day : String(day));
      const clock = (hour < 10 ? '0' + hour : String(hour)) + ':' + (minute < 10 ? '0' + minute : String(minute));
      return { kind: 'at', date: date, time: clock, timeZone: zone };
    }
    return { kind: 'after', minutes: 10 };
  }

  private async undoDelete(): Promise<void> {
    const task = this.undoSnapshot;
    const client = this.client;
    if (!task || !client || this.loading || !this.valid()) { return; }
    if (this.undoTimer >= 0) { clearTimeout(this.undoTimer); this.undoTimer = -1; }
    const token = ++this.serial;
    this.loading = true;
    this.loadingKind = 'write';
    const kind = task.targetKind === 'new_once' || task.targetKind === 'new' ? task.targetKind : 'session';
    const ok = await client.createTimed(task.title, task.prompt, this.restoreDraft(task), kind);
    if (ok && task.status === 'paused' && client.createdTask !== undefined) {
      await client.change(client.createdTask, 'pause');
    }
    if (!this.current(token)) { return; }
    this.loading = false;
    this.loadingKind = '';
    if (ok) { this.clearUndo(); } else { this.clearUndo(); }
    this.getUIContext().getPromptAction().showToast({
      message: ok ? $r('app.string.mobile_schedule_restored') : $r('app.string.mobile_schedule_undo_failed')
    });
    await this.refresh();
  }

  private useRecommendation(preset: SchedulePreset): void {
    if (this.loading || !this.valid()) { return; }
    this.resetEditorFields();
    this.editing = true;
    this.editingTask = undefined;
    this.taskName = preset.title;
    this.instruction = preset.prompt;
    this.mode = preset.mode;
    this.startTime = preset.clock;
    this.weekdayMask = preset.weekdayMask;
    this.timeZone = scheduleDeviceZone();
    this.timeZone = this.timeZone.length > 0 ? this.timeZone : 'UTC';
    this.startDate = this.todayValue();
    this.page = PAGE_NEW;
  }

  private setScope(value: string): void {
    if (this.scope === value || this.loading || this.editing) { return; }
    this.scope = value;
    this.selectedTaskId = '';
    this.opened = '';
    this.records = [];
    this.historyFailed = false;
    if (this.page !== PAGE_LIST) { this.page = PAGE_LIST; }
    this.requestRefresh();
    if (value === 'all') { this.loadLimits(); }
  }

  private setGlobalFilter(value: string): void {
    if (this.globalFilter === value || this.loading || this.editing) { return; }
    this.globalFilter = value;
    this.selectedTaskId = '';
    this.opened = '';
    this.records = [];
    this.requestRefresh();
  }

  private async loadLimits(): Promise<void> {
    const client = this.client;
    if (!client || !this.valid()) { return; }
    const seconds = await client.loadDeliveryLimits();
    if (client === this.client && this.valid() && seconds !== undefined) {
      this.deliveryLimitSeconds = seconds;
    }
  }

  private targetLabel(task: MobileSchedule): Resource {
    if (task.targetKind === 'new_once') { return $r('app.string.mobile_schedule_target_new_once'); }
    if (task.targetKind === 'new') { return $r('app.string.mobile_schedule_target_new'); }
    return $r('app.string.mobile_schedule_target_session');
  }

  private weekdayLabel(day: number): Resource {
    switch (day) {
      case 1: return $r('app.string.mobile_schedule_weekday_1');
      case 2: return $r('app.string.mobile_schedule_weekday_2');
      case 3: return $r('app.string.mobile_schedule_weekday_3');
      case 4: return $r('app.string.mobile_schedule_weekday_4');
      case 5: return $r('app.string.mobile_schedule_weekday_5');
      case 6: return $r('app.string.mobile_schedule_weekday_6');
      default: return $r('app.string.mobile_schedule_weekday_7');
    }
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
  TaskRow(task: MobileSchedule) {
    Row({ space: 8 }) {
      Column({ space: 3 }) {
        Text(maskedDisplay(task.title)).fontSize(15).fontWeight(500).fontColor(Light.TEXT)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        Row({ space: 8 }) {
          Text(this.status(task)).fontSize(12)
            .fontColor(task.status === 'active' ? Light.ACCENT : Light.TEXT_SECONDARY)
          Text(scheduleTime(task.status === 'ended' ? task.lastDeliveredAt : task.scheduledAt))
            .fontSize(12).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.width('100%')
        if (this.scope === 'all') {
          Text(this.targetLabel(task)).fontSize(11).fontColor(Light.TEXT_TERTIARY).width('100%')
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }
      .layoutWeight(1).alignItems(HorizontalAlign.Start)
      SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([Light.TEXT_TERTIARY])
    }
    .width('100%').padding({ left: 14, right: 12, top: 11, bottom: 11 })
    .borderRadius(14).backgroundColor(Light.SURFACE_ALT)
    .onClick((): void => { this.openDetail(task); })
  }

  @Builder
  ListLayer() {
    Column({ space: 0 }) {
      Row({ space: 8 }) {
        Button($r('app.string.mobile_schedule_scope_session'))
          .layoutWeight(1).height(32).fontSize(13)
          .fontColor(this.scope !== 'all' ? Color.White : Light.ACCENT)
          .backgroundColor(this.scope !== 'all' ? Light.ACCENT : Light.ACCENT_SOFT)
          .padding({ left: 8, right: 8 })
          .enabled(!this.loading && !this.editing)
          .onClick((): void => { this.setScope('session'); })
        Button($r('app.string.mobile_schedule_scope_all'))
          .layoutWeight(1).height(32).fontSize(13)
          .fontColor(this.scope === 'all' ? Color.White : Light.ACCENT)
          .backgroundColor(this.scope === 'all' ? Light.ACCENT : Light.ACCENT_SOFT)
          .padding({ left: 8, right: 8 })
          .enabled(!this.loading && !this.editing)
          .onClick((): void => { this.setScope('all'); })
      }
      .width('100%').margin({ bottom: 8 })
      if (this.scope === 'all') {
        Row({ space: 6 }) {
          Button($r('app.string.mobile_schedule_filter_all'))
            .height(28).fontSize(12)
            .fontColor(this.globalFilter === 'all' ? Color.White : Light.TEXT_SECONDARY)
            .backgroundColor(this.globalFilter === 'all' ? Light.ACCENT : Light.SURFACE_ALT)
            .padding({ left: 10, right: 10 })
            .enabled(!this.loading)
            .onClick((): void => { this.setGlobalFilter('all'); })
          Button($r('app.string.mobile_schedule_filter_active'))
            .height(28).fontSize(12)
            .fontColor(this.globalFilter === 'active' ? Color.White : Light.TEXT_SECONDARY)
            .backgroundColor(this.globalFilter === 'active' ? Light.ACCENT : Light.SURFACE_ALT)
            .padding({ left: 10, right: 10 })
            .enabled(!this.loading)
            .onClick((): void => { this.setGlobalFilter('active'); })
          Button($r('app.string.mobile_schedule_filter_inactive'))
            .height(28).fontSize(12)
            .fontColor(this.globalFilter === 'inactive' ? Color.White : Light.TEXT_SECONDARY)
            .backgroundColor(this.globalFilter === 'inactive' ? Light.ACCENT : Light.SURFACE_ALT)
            .padding({ left: 10, right: 10 })
            .enabled(!this.loading)
            .onClick((): void => { this.setGlobalFilter('inactive'); })
          Button($r('app.string.mobile_schedule_clear_ended'))
            .height(28).fontSize(12).fontColor(Light.DANGER)
            .backgroundColor(Light.SURFACE_ALT)
            .padding({ left: 8, right: 8 })
            .layoutWeight(1)
            .enabled(!this.loading && !this.editing)
            .onClick((): void => { this.clearEndedDialog(); })
        }
        .width('100%').margin({ bottom: 8 })
      }
      if (this.undoId.length > 0) {
        Row({ space: 8 }) {
          Text($r('app.string.mobile_schedule_removed_notice', this.undoTitle))
            .fontSize(13).fontColor(Light.TEXT).layoutWeight(1)
            .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          Button($r('app.string.mobile_schedule_undo'))
            .height(30).fontSize(12).fontColor(Light.ACCENT)
            .backgroundColor(Light.ACCENT_SOFT)
            .padding({ left: 10, right: 10 })
            .enabled(!this.loading)
            .onClick((): void => { this.undoDelete(); })
          Button($r('app.string.mobile_schedule_dismiss'))
            .height(30).fontSize(12).fontColor(Light.TEXT_SECONDARY)
            .backgroundColor(Light.SURFACE_ALT)
            .padding({ left: 10, right: 10 })
            .onClick((): void => { this.dismissUndo(); })
        }
        .width('100%').padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .borderRadius(12).backgroundColor(Light.ACCENT_SOFT).margin({ bottom: 8 })
      }
      Scroll() {
        Column({ space: 8 }) {
          if (this.selectedTaskId && !this.loading && !this.failed &&
            this.tasks.length > 0 && this.tasks[0].id !== this.selectedTaskId) {
            Text($r('app.string.mobile_schedule_gone')).fontSize(12).fontColor(Light.TEXT_SECONDARY)
          }
          if (this.failed && !this.loading) {
            Column({ space: 10 }) {
              SymbolGlyph($r('sys.symbol.clock')).fontSize(34).fontColor([Light.TEXT_TERTIARY])
              Text($r('app.string.mobile_schedule_failed')).fontSize(15).fontColor(Light.TEXT_SECONDARY)
            }.width('100%').padding({ top: 26 })
          } else if (this.tasks.length === 0) {
            if (this.loading) {
              Column() {
                LoadingProgress().width(32).height(32)
              }.width('100%').padding({ top: 26 })
            } else {
              Column({ space: 10 }) {
                SymbolGlyph($r('sys.symbol.clock')).fontSize(34).fontColor([Light.TEXT_TERTIARY])
                Text($r('app.string.mobile_schedule_empty')).fontSize(15).fontColor(Light.TEXT_SECONDARY)
              }.width('100%').padding({ top: 26 })
              if (this.scope === 'all' && this.globalFilter === 'all') {
                Column({ space: 8 }) {
                  Text($r('app.string.mobile_schedule_recommend_heading')).fontSize(13)
                    .fontColor(Light.TEXT_SECONDARY).width('100%')
                  ForEach(SCHEDULE_PRESETS, (preset: SchedulePreset) => {
                    Column({ space: 2 }) {
                      Text(preset.title).fontSize(14).fontWeight(500).fontColor(Light.TEXT).width('100%')
                      Text(preset.description).fontSize(12).fontColor(Light.TEXT_SECONDARY).width('100%')
                      Text(preset.scheduleText).fontSize(12).fontColor(Light.ACCENT).width('100%')
                    }
                    .width('100%').alignItems(HorizontalAlign.Start).padding(12)
                    .borderRadius(12).backgroundColor(Light.SURFACE_ALT)
                    .onClick((): void => { this.useRecommendation(preset); })
                  }, (preset: SchedulePreset): string => preset.title)
                }
                .width('100%').alignItems(HorizontalAlign.Start).padding({ top: 8 })
              }
            }
          } else {
            ForEach(this.tasks, (task: MobileSchedule) => {
              this.TaskRow(task)
            }, (task: MobileSchedule): string => this.taskKey(task))
          }
        }
        .width('100%')
        .onAreaChange((_previous: Area, area: Area): void => { this.measure(PAGE_LIST, area); })
      }
      .layoutWeight(1).width('100%').align(Alignment.Top)
      if (this.failed) {
        MobileSheetActions({ actionHeight: 44 }) {
          Row() {
            Button(this.loading ? $r('app.string.mobile_schedule_inflight') : $r('app.string.mobile_schedule_retry'))
              .width('100%').height(44).fontSize(15).fontColor(neutralText())
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .enabled(!this.loading)
              .onClick((): void => { this.refresh(); })
          }.width('100%')
        }
      } else {
        MobileSheetActions({ actionHeight: 44 }) {
          Row() {
            Button(this.loading ? $r('app.string.mobile_schedule_inflight') : $r('app.string.mobile_schedule_new'))
              .width('100%').height(44).fontSize(15).fontColor(Color.White)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint()))
              .enabled(!this.loading)
              .onClick((): void => { this.startCreate(); })
          }.width('100%')
        }
      }
    }
    .width('100%').height('100%').padding({ left: 16, right: 16, bottom: 14 })
  }

  @Builder
  DetailBody(task: MobileSchedule) {
    Column() {
      Scroll() {
        Column({ space: 10 }) {
          Row({ space: 8 }) {
            Text(maskedDisplay(task.title)).fontSize(18).fontWeight(600).fontColor(Light.TEXT).layoutWeight(1)
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(this.status(task)).fontSize(13)
              .fontColor(task.status === 'active' ? Light.ACCENT : Light.TEXT_SECONDARY)
          }.width('100%').alignItems(VerticalAlign.Top)
          Text(maskedDisplay(task.prompt)).fontSize(14).lineHeight(21).fontColor(Light.TEXT)
            .copyOption(CopyOptions.LocalDevice).width('100%')
          Column({ space: 3 }) {
            Row({ space: 6 }) {
              Text(scheduleFrequency(task)).fontColor(Light.TEXT).fontSize(14)
              if (task.count > 1) {
                Text($r('app.string.mobile_schedule_total', task.count))
                  .fontColor(Light.TEXT_SECONDARY).fontSize(13)
              }
            }
            if (task.status !== 'ended' || task.lastDeliveredAt) {
              Text(scheduleTime(task.status === 'ended' ? task.lastDeliveredAt : task.scheduledAt))
                .fontSize(13).fontColor(Light.TEXT_SECONDARY).width('100%')
            }
          }.width('100%').alignItems(HorizontalAlign.Start)
          if (task.status !== 'ended') {
            Row({ space: 8 }) {
              Text($r('app.string.mobile_schedule_next_run')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
              Text(scheduleTime(task.scheduledAt)).fontSize(13).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }.width('100%')
          }
          if (typeof task.timeZone === 'string' && task.timeZone.length > 0) {
            Row({ space: 8 }) {
              Text($r('app.string.mobile_schedule_timezone')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
              Text(task.timeZone).fontSize(13).fontColor(Light.TEXT).layoutWeight(1)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }.width('100%')
          }
          if (task.kind === 'weekly' && Array.isArray(task.weekdays) && task.weekdays.length > 0) {
            Row({ space: 8 }) {
              Text($r('app.string.mobile_schedule_weekly')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
              Text(scheduleWeekdayValue(scheduleWeekdayMaskOf(task.weekdays)) +
                (typeof task.clock === 'string' && task.clock.length > 0 ? '  ' + task.clock : ''))
                .fontSize(13).fontColor(Light.TEXT).layoutWeight(1)
            }.width('100%')
          } else if (task.kind === 'daily' && typeof task.clock === 'string' && task.clock.length > 0) {
            Row({ space: 8 }) {
              Text($r('app.string.mobile_schedule_daily')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
              Text(task.clock).fontSize(13).fontColor(Light.TEXT).layoutWeight(1)
            }.width('100%')
          }
          if (task.kind === 'cron' && typeof task.cronExpression === 'string' && task.cronExpression.length > 0) {
            Text(maskedDisplay(task.cronExpression)).fontSize(13).fontColor(Light.TEXT)
              .copyOption(CopyOptions.LocalDevice).width('100%')
          }
          if (task.kind === 'rrule' && typeof task.rruleText === 'string' && task.rruleText.length > 0) {
            Text(maskedDisplay(task.rruleText)).fontSize(13).fontColor(Light.TEXT)
              .copyOption(CopyOptions.LocalDevice).width('100%')
          }
          if (typeof task.targetKind === 'string' && task.targetKind.length > 0) {
            Row({ space: 8 }) {
              Text($r('app.string.mobile_schedule_target')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
              Text(this.targetLabel(task)).fontSize(13).fontColor(Light.TEXT).layoutWeight(1)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              if (typeof task.targetSessionId === 'string' && task.targetSessionId.length > 0 &&
                task.targetSessionId !== this.session) {
                Text($r('app.string.mobile_schedule_open_target')).fontSize(13).fontColor(Light.ACCENT)
                  .onClick((): void => { this.openTarget(task.targetSessionId); })
              }
            }.width('100%')
            if ((task.targetKind === 'new_once' || task.targetKind === 'new') && this.deliveryLimitSeconds > 0) {
              Text($r('app.string.mobile_schedule_fresh_session_limit', this.deliveryLimitSeconds))
                .fontSize(12).fontColor(Light.TEXT_SECONDARY).width('100%')
            }
          }
          if (task.status !== 'ended' && !task.running) {
            Button($r('app.string.mobile_schedule_run_now'))
              .height(34).fontSize(13).fontColor(Light.ACCENT).backgroundColor(Light.ACCENT_SOFT)
              .padding({ left: 12, right: 12 })
              .enabled(!this.loading)
              .onClick((): void => { this.runNow(task); })
          }
          Divider().strokeWidth(0.5).color(Light.HAIRLINE)
          Column({ space: 0 }) {
            Row({ space: 6 }) {
              Text($r('app.string.mobile_schedule_history')).fontSize(14).fontColor(Light.TEXT).layoutWeight(1)
              SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([Light.TEXT_TERTIARY])
            }
            .width('100%').height(40).padding({ left: 12, right: 10 })
            .enabled(!this.loading)
            .onClick((): void => { this.openHistory(task); })
            Divider().strokeWidth(0.5).color(Light.HAIRLINE).margin({ left: 12, right: 12 })
            Row() {
              Text($r('app.string.mobile_schedule_delete')).fontSize(14).fontColor(Light.DANGER).layoutWeight(1)
            }
            .width('100%').height(38).padding({ left: 12, right: 10 })
            .enabled(!this.loading && !task.running && task.updatedAt.length > 0)
            .onClick((): void => { this.confirm('delete', task); })
          }
          .width('100%').borderRadius(12).backgroundColor(Light.SURFACE_ALT)
        }
        .width('100%').alignItems(HorizontalAlign.Start).padding({ top: 2, bottom: 8 })
        .onAreaChange((_previous: Area, area: Area): void => { this.measure(PAGE_DETAIL, area); })
      }
      .layoutWeight(1).width('100%').align(Alignment.Top)
      if (task.status !== 'ended') {
        MobileSheetActions({ actionHeight: 44 }) {
          Row({ space: 10 }) {
            Button(task.status === 'active' ? $r('app.string.mobile_schedule_pause') :
              $r('app.string.mobile_schedule_resume'))
              .layoutWeight(1).height(44).fontSize(15).fontColor(neutralText())
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .enabled(!this.loading && !task.running && task.updatedAt.length > 0)
              .onClick((): void => {
                if (task.status === 'active') { this.applyChange('pause', task); }
                else { this.confirm('resume', task); }
              })
            Button($r('app.string.mobile_schedule_edit'))
              .layoutWeight(1).height(44).fontSize(15).fontWeight(FontWeight.Medium)
              .fontColor(immersiveMaterialSupported() ? Color.White : Light.ON_ACCENT)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint()))
              .enabled(!this.loading && !task.running && task.updatedAt.length > 0)
              .onClick((): void => { this.openEdit(task); })
          }.width('100%')
        }
      }
    }
    .width('100%').height('100%').padding({ left: 16, right: 16, bottom: 14 })
  }

  @Builder
  DetailLayer() {
    ForEach(this.selectedTasks(), (task: MobileSchedule) => {
      this.DetailBody(task)
    }, (task: MobileSchedule): string => this.taskKey(task))
    if (this.selectedTasks().length === 0 && this.l1Active) {
      Column({ space: 10 }) {
        SymbolGlyph($r('sys.symbol.clock')).fontSize(34).fontColor([Light.TEXT_TERTIARY])
        Text($r('app.string.mobile_schedule_gone')).fontSize(14).fontColor(Light.TEXT_SECONDARY)
      }
      .width('100%').height('100%').justifyContent(FlexAlign.Center)
      .onAreaChange((_previous: Area, area: Area): void => { this.measure(PAGE_DETAIL, area); })
    }
  }

  @Builder
  DeliveryList() {
    if (this.loading && !this.records.length) {
      LoadingProgress().width(20).height(20)
    } else if (this.historyFailed) {
      Column({ space: 8 }) {
        Text($r('app.string.mobile_schedule_history_fail')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
        Button($r('app.string.mobile_schedule_retry'))
          .height(32).fontSize(13).fontColor(Light.ACCENT).backgroundColor(Light.ACCENT_SOFT)
          .padding({ left: 12, right: 12 })
          .enabled(!this.loading)
          .onClick((): void => { this.retryHistory(); })
      }.alignItems(HorizontalAlign.Start)
    } else if (this.records.length === 0) {
      Text($r('app.string.mobile_schedule_none')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
    } else {
      Text($r('app.string.mobile_schedule_history_hint')).fontSize(12).fontColor(Light.TEXT_SECONDARY)
      ForEach(this.records, (record: MobileDelivery) => {
        Column({ space: 4 }) {
          Row({ space: 8 }) {
            Text($r('app.string.mobile_schedule_delivered')).fontSize(12).fontColor(Light.SUCCESS)
            Text(scheduleTime(record.deliveredAt)).fontSize(13).fontColor(Light.TEXT).layoutWeight(1)
          }.width('100%')
          if (scheduleTime(record.scheduledAt) !== scheduleTime(record.deliveredAt)) {
            Row({ space: 8 }) {
              Text($r('app.string.mobile_schedule_scheduled')).fontSize(12).fontColor(Light.TEXT_SECONDARY)
              Text(scheduleTime(record.scheduledAt)).fontSize(13).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
            }.width('100%')
          }
          if (typeof record.targetSessionId === 'string' && record.targetSessionId.length > 0 &&
            record.targetSessionId !== this.session) {
            Row({ space: 8 }) {
              Text($r('app.string.mobile_schedule_delivery_target')).fontSize(12)
                .fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
              Text($r('app.string.mobile_schedule_open_target')).fontSize(12).fontColor(Light.ACCENT)
                .onClick((): void => {
                  if (typeof record.targetSessionId === 'string') { this.openTarget(record.targetSessionId); }
                })
            }.width('100%')
          }
        }
        .width('100%').padding({ left: 12, right: 12, top: 9, bottom: 9 })
        .borderRadius(12).backgroundColor(Light.SURFACE_ALT).alignItems(HorizontalAlign.Start)
      }, (record: MobileDelivery, i: number): string => String(i) + ':' + record.deliveredAt + ':' + record.scheduledAt)
    }
  }

  @Builder
  HistoryPage() {
    Column() {
      Scroll() {
        Column({ space: 8 }) {
          if (this.selectedTitle().length > 0) {
            Text(this.selectedTitle()).fontSize(13).fontColor(Light.TEXT_SECONDARY)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          }
          this.DeliveryList()
        }
        .width('100%').alignItems(HorizontalAlign.Start).padding({ top: 2, bottom: 8 })
        .onAreaChange((_previous: Area, area: Area): void => { this.measure(PAGE_HISTORY, area); })
      }
      .layoutWeight(1).width('100%').align(Alignment.Top)
    }
    .width('100%').height('100%').padding({ left: 16, right: 16, bottom: 14 })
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
      Row({ space: 8 }) {
        this.ModeChoice($r('app.string.mobile_schedule_at'), 'at')
        this.ModeChoice($r('app.string.mobile_schedule_daily'), 'daily')
        this.ModeChoice($r('app.string.mobile_schedule_weekly'), 'weekly')
      }.width('100%')
      if (this.mode === 'at') {
        TextInput({ text: this.startDate, placeholder: $r('app.string.mobile_schedule_date_hint') })
          .height(40).fontSize(15).fontColor(Light.TEXT).backgroundColor(Light.FIELD_BG)
          .onChange((text: string): void => { this.startDate = text; })
      }
      if (this.mode === 'at' || this.mode === 'daily' || this.mode === 'weekly') {
        Row({ space: 8 }) {
          Text($r('app.string.mobile_schedule_clock_hint')).fontSize(14).fontColor(Light.TEXT_SECONDARY).layoutWeight(1)
          TextInput({ text: this.startTime }).width(100).maxLength(5).fontSize(15)
            .fontColor(Light.TEXT).backgroundColor(Light.FIELD_BG)
            .onChange((text: string): void => { this.startTime = text; })
        }.width('100%')
      }
      if (this.mode === 'weekly') {
        Column({ space: 6 }) {
          Text($r('app.string.mobile_schedule_weekdays')).fontSize(14).fontColor(Light.TEXT).width('100%')
          Row({ space: 4 }) {
            ForEach([1, 2, 3, 4, 5, 6, 7], (day: number) => {
              Button(this.weekdayLabel(day))
                .layoutWeight(1).height(32).fontSize(12).padding(0)
                .fontColor((this.weekdayMask & (1 << (day - 1))) !== 0 ? Color.White : Light.ACCENT)
                .backgroundColor((this.weekdayMask & (1 << (day - 1))) !== 0 ? Light.ACCENT : Light.ACCENT_SOFT)
                .onClick((): void => { this.weekdayMask = this.weekdayMask ^ (1 << (day - 1)); })
            }, (day: number): string => String(day))
          }.width('100%')
          if (this.weekdayMask === 0) {
            Text($r('app.string.mobile_schedule_weekday_required')).fontSize(12).fontColor(Light.DANGER).width('100%')
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
      if (this.mode === 'at' || this.mode === 'daily' || this.mode === 'weekly') {
        Column({ space: 4 }) {
          Text($r('app.string.mobile_schedule_timezone_hint')).fontSize(12)
            .fontColor(Light.TEXT_SECONDARY).width('100%')
          Row({ space: 6 }) {
            TextInput({ text: this.timeZone, placeholder: 'UTC' }).layoutWeight(1).height(38).fontSize(14)
              .fontColor(Light.TEXT).backgroundColor(Light.FIELD_BG)
              .onChange((text: string): void => { this.timeZone = text; })
            Button($r('app.string.mobile_schedule_timezone_local')).height(38).fontSize(12)
              .fontColor(Light.ACCENT).backgroundColor(Light.ACCENT_SOFT).padding({ left: 8, right: 8 })
              .onClick((): void => { this.timeZone = scheduleDeviceZone(); })
            Button($r('app.string.mobile_schedule_timezone_utc')).height(38).fontSize(12)
              .fontColor(Light.ACCENT).backgroundColor(Light.ACCENT_SOFT).padding({ left: 8, right: 8 })
              .onClick((): void => { this.timeZone = 'UTC'; })
          }.width('100%')
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
      if (!this.editingTask && this.scope === 'all') {
        Column({ space: 6 }) {
          Text($r('app.string.mobile_schedule_target')).fontSize(14).fontColor(Light.TEXT).width('100%')
          Row({ space: 6 }) {
            Button($r('app.string.mobile_schedule_target_session'))
              .layoutWeight(1).height(34).fontSize(12).padding({ left: 4, right: 4 })
              .fontColor(this.targetKind === 'session' ? Color.White : Light.ACCENT)
              .backgroundColor(this.targetKind === 'session' ? Light.ACCENT : Light.ACCENT_SOFT)
              .onClick((): void => { this.targetKind = 'session'; })
            Button($r('app.string.mobile_schedule_target_new_once'))
              .layoutWeight(1).height(34).fontSize(12).padding({ left: 4, right: 4 })
              .fontColor(this.targetKind === 'new_once' ? Color.White : Light.ACCENT)
              .backgroundColor(this.targetKind === 'new_once' ? Light.ACCENT : Light.ACCENT_SOFT)
              .onClick((): void => { this.targetKind = 'new_once'; })
            Button($r('app.string.mobile_schedule_target_new'))
              .layoutWeight(1).height(34).fontSize(12).padding({ left: 4, right: 4 })
              .fontColor(this.targetKind === 'new' ? Color.White : Light.ACCENT)
              .backgroundColor(this.targetKind === 'new' ? Light.ACCENT : Light.ACCENT_SOFT)
              .onClick((): void => { this.targetKind = 'new'; })
          }.width('100%')
          if (this.targetKind !== 'session' && this.deliveryLimitSeconds > 0) {
            Text($r('app.string.mobile_schedule_fresh_session_limit', this.deliveryLimitSeconds))
              .fontSize(12).fontColor(Light.TEXT_SECONDARY).width('100%')
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
      if (this.editingTask && this.mode === 'keep') {
        Text($r('app.string.mobile_schedule_rule_preserved')).fontSize(12)
          .fontColor(Light.TEXT_SECONDARY).width('100%')
      }
      if (this.editorPreview().length > 0) {
        Row({ space: 6 }) {
          Text($r('app.string.mobile_schedule_preview')).fontSize(12).fontColor(Light.TEXT_SECONDARY)
          Text(this.editorPreview()).fontSize(12).fontColor(Light.TEXT).layoutWeight(1)
        }.width('100%')
      }
      if (this.usesMinutes()) {
        Row({ space: 8 }) {
          Text(this.mode === 'every' ? $r('app.string.mobile_schedule_every_label') :
            $r('app.string.mobile_schedule_delay'))
            .fontSize(15).fontColor(Light.TEXT).layoutWeight(1)
          TextInput({ text: this.minutes }).type(InputType.Number).width(100).maxLength(6).fontSize(15)
            .fontColor(Light.TEXT).backgroundColor(Light.FIELD_BG)
            .onChange((text: string): void => { this.minutes = text; })
          Text(this.mode === 'every' ? $r('app.string.mobile_schedule_unit') :
            $r('app.string.mobile_schedule_minutes')).fontSize(14).fontColor(Light.TEXT_SECONDARY)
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

  @Builder
  EditorPage(pageKey: string) {
    Column() {
      Scroll() {
        Column({ space: 12 }) {
          this.Editor()
        }
        .width('100%').alignItems(HorizontalAlign.Start).padding({ top: 2, bottom: 8 })
        .onAreaChange((_previous: Area, area: Area): void => { this.measure(pageKey, area); })
      }
      .layoutWeight(1).width('100%').align(Alignment.Top)
      MobileSheetActions({ actionHeight: 44 }) {
        Row() {
          Button(this.loading ? $r('app.string.mobile_schedule_inflight') :
            this.editingTask ? $r('app.string.mobile_schedule_save_edit') :
              this.mode === 'every' ? $r('app.string.mobile_schedule_save_repeat') :
                $r('app.string.mobile_schedule_save'))
            .width('100%').height(44).fontSize(15).fontColor(Color.White)
            .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
            .systemMaterial(actionButtonMaterial(accentTint()))
            .enabled(!this.loading && this.editing && this.ready())
            .onClick((): void => {
              if (this.editingTask) { this.confirm('edit', this.editingTask); }
              else { this.confirm('create'); }
            })
        }.width('100%')
      }
    }
    .width('100%').height('100%').padding({ left: 16, right: 16, bottom: 14 })
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.ListLayer()
      }
      .width('100%').height('100%')
      .translate({ x: this.l1Active ? '-28%' : '0%' })
      .scale({ x: this.l1Active ? 0.96 : 1, y: this.l1Active ? 0.96 : 1 })
      .opacity(this.l1Active ? 0 : 1)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.l1Active ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)

      if (this.l1Content.length > 0) {
        Column() {
          if (this.l1Content === PAGE_DETAIL) {
            this.DetailLayer()
          } else if (this.l1Content === PAGE_NEW) {
            this.EditorPage(PAGE_NEW)
          }
        }
        .width('100%').height('100%')
        .translate({ x: !this.l1Active ? '28%' : (this.l2Active ? '-28%' : '0%') })
        .scale({
          x: this.l1Active && !this.l2Active ? 1 : 0.96,
          y: this.l1Active && !this.l2Active ? 1 : 0.96
        })
        .opacity(this.l1Active && !this.l2Active ? 1 : 0)
        .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
        .hitTestBehavior(this.l1Active && !this.l2Active ?
          HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
      }

      if (this.l2Content.length > 0) {
        Column() {
          if (this.l2Content === PAGE_EDIT) {
            this.EditorPage(PAGE_EDIT)
          } else if (this.l2Content === PAGE_HISTORY) {
            this.HistoryPage()
          }
        }
        .width('100%').height('100%')
        .translate({ x: this.l2Active ? '0%' : '28%' })
        .scale({ x: this.l2Active ? 1 : 0.96, y: this.l2Active ? 1 : 0.96 })
        .opacity(this.l2Active ? 1 : 0)
        .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
        .hitTestBehavior(this.l2Active ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
      }
    }
    .width('100%').layoutWeight(1).clip(true)
  }
}
