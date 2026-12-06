import { dialogMaterial } from 'platform';
import { getArray, getBoolean, getNumber, getRecord, getString } from 'connection';
import type { RpcResult } from 'connection';
import { DesktopHostActions, desktopHostProblem } from './DesktopHostActions';
import { desktopMenuOptions } from './DesktopMenuOptions';
import { DesktopMenuRows } from './DesktopMenuList';
import type { DesktopMenuEntry } from './DesktopMenuList';
import { DesktopScheduleCatalog, desktopScheduleNextTime, desktopScheduleRows,
  desktopScheduleSearchKeys, desktopScheduleShowsRecommendations } from './DesktopScheduleCatalog';
import type { DesktopScheduleCatalogSnapshot } from './DesktopScheduleCatalog';
import { DesktopScheduleRecommendations } from './DesktopScheduleRecommendations';
import type { DesktopScheduleLocation } from './DesktopWorkspaceHandoff';
import { loadDesktopPluginComponentSearch } from './DesktopPluginComponentSearch';
import type { DesktopPluginComponentSearch, DesktopPluginComponentSearchFactory } from './DesktopPluginComponentSearch';

interface ScheduleRuleChoice {
  id: string;
  title: Resource;
  placeholder: ResourceStr;
}

const RULES: ScheduleRuleChoice[] = [
  { 'id': 'after', 'title': $r('app.string.desktop_schedule_rule_after'),
    placeholder: $r('app.string.desktop_schedule_rule_after_placeholder') },
  { 'id': 'at', 'title': $r('app.string.desktop_schedule_rule_at'),
    placeholder: $r('app.string.desktop_schedule_rule_at_placeholder') },
  { 'id': 'every', 'title': $r('app.string.desktop_schedule_rule_every'),
    placeholder: $r('app.string.desktop_schedule_rule_every_placeholder') },
  { 'id': 'daily', 'title': $r('app.string.desktop_schedule_rule_daily'),
    placeholder: $r('app.string.desktop_schedule_field_time') },
  { 'id': 'weekly', 'title': $r('app.string.desktop_schedule_rule_weekly'),
    placeholder: $r('app.string.desktop_schedule_field_time') },
  { 'id': 'cron', 'title': $r('app.string.desktop_schedule_rule_cron'),
    placeholder: $r('app.string.desktop_schedule_rule_cron_placeholder') },
  { 'id': 'rrule', 'title': $r('app.string.desktop_schedule_rule_rrule'), placeholder: '' }
];

const TARGETS: ScheduleRuleChoice[] = [
  { 'id': 'new_once', 'title': $r('app.string.desktop_schedule_target_new_once'), placeholder: '' },
  { 'id': 'new', 'title': $r('app.string.desktop_schedule_target_new'), placeholder: '' },
  { 'id': 'session', 'title': $r('app.string.desktop_schedule_target_session'), placeholder: '' }
];

const WEEKDAYS: Resource[] = [
  $r('app.string.desktop_schedule_weekday_1'),
  $r('app.string.desktop_schedule_weekday_2'),
  $r('app.string.desktop_schedule_weekday_3'),
  $r('app.string.desktop_schedule_weekday_4'),
  $r('app.string.desktop_schedule_weekday_5'),
  $r('app.string.desktop_schedule_weekday_6'),
  $r('app.string.desktop_schedule_weekday_7')
];

// WebUI 的 next run / delivered occurrence 都走 formatScheduleNextRun：月 + 日 + 两位时:分，
// 不带秒，跨年时才补年份（schedule-format.ts:357-369、:413-425）。toLocaleString() 默认带秒，
// 会把「12月8日 09:00」写成「2026/12/8 09:00:00」，这里按同一字段集重排。
function formatTime(iso: string): string {
  const value = Date.parse(iso);
  if (Number.isNaN(value)) {
    return iso;
  }
  const at = new Date(value);
  return at.getFullYear() === new Date().getFullYear() ?
    at.toLocaleString(undefined, {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
    }) :
    at.toLocaleString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
    });
}

@Component
export struct DesktopSchedulePane {
  host?: DesktopHostActions;
  catalog?: DesktopScheduleCatalog;
  @Prop sessionId: string = '';
  @Prop workspacePath: string = '';
  @Prop draftBusy: boolean = false;
  @Prop requestedLocation?: DesktopScheduleLocation = undefined;
  onOpenSession: (id: string) => void = (_: string): void => {};
  onDraft: (prompt: Resource) => void = (_: Resource): void => {};
  onWeb: (location: DesktopScheduleLocation) => void = (_: DesktopScheduleLocation): void => {};
  onLocationRestored: () => void = (): void => {};
  onRouteChange: (location: DesktopScheduleLocation) => void = (_location: DesktopScheduleLocation): void => {};
  private routeTimer: number = -1;
  @State private tasks: Object[] = [];
  @State private rows: Object[] = [];
  @State private catalogError: string = '';
  @State private catalogLoading: boolean = false;
  @State private catalogReady: boolean = false;
  @State @Watch('reportRoute') private filter: string = 'active';
  @State private search: string = '';
  @State private searchPending: boolean = false;
  @State private searchFailed: boolean = false;
  private orderedSource?: Object[];
  private orderedFilter: string = '';
  private orderedRows: Object[] = [];
  private searchIndex?: DesktopPluginComponentSearch;
  private searchRevision: number = 0;
  @State private paneWidth: number = 0;
  @State private conflict: boolean = false;
  private stopCatalog?: () => void;
  private originalTitle: string = '';
  private originalPrompt: string = '';
  private failureCode: string = '';
  private confirmId: number = -1;
  private confirmOpening: boolean = false;
  private confirmVersion: number = 0;
  @State private deliveries: Object[] = [];
  @State private nextBefore: string = '';
  @State @Watch('reportRoute') private historyId: string = '';
  @State private status: string | Resource = '';
  @State private busy: boolean = false;
  @State private editing: boolean = false;
  @State @Watch('reportRoute') private editId: string = '';
  @State private revision: string = '';
  @State private title: string = '';
  @State private prompt: string = '';
  @State private kind: string = 'after';
  @State private rule: string = '';
  @State private time: string = '';
  @State private zone: string = 'Asia/Shanghai';
  @State private weekday: number[] = [];
  @State private targetKind: string = 'new_once';
  @State private targetSession: string = '';
  @State private cwd: string = '';
  @State private preset: string = '';
  private originalKind: string = '';
  private originalRule: string = '';
  private originalTime: string = '';
  private originalZone: string = '';
  private originalWeekdays: string = '';
  private originalTarget: string = '';
  private originalSession: string = '';
  private originalDirectory: string = '';
  private originalPreset: string = '';
  private active: boolean = false;
  private pendingLocation?: DesktopScheduleLocation;

  aboutToAppear(): void {
    this.active = true;
    this.pendingLocation = this.requestedLocation;
    if (this.pendingLocation !== undefined) {
      this.filter = this.pendingLocation.filter ?? this.filter;
      this.search = this.pendingLocation.query ?? this.search;
    }
    this.stopCatalog = this.catalog?.watch((snapshot: DesktopScheduleCatalogSnapshot): void => {
      if (!this.active) { return; }
      this.tasks = snapshot.tasks;
      this.refilter();
      this.catalogError = snapshot.error;
      this.catalogLoading = snapshot.loading;
      this.catalogReady = snapshot.ready;
      if (!snapshot.loading && !snapshot.error && this.detailId() && !this.taskById(this.detailId()) &&
          !this.hasDraftChanges()) { this.closeDetail(); }
      if (!snapshot.loading && !snapshot.error && snapshot.ready) { this.restoreRequestedLocation(); }
    });
  }

  private takePendingLocation(): DesktopScheduleLocation | undefined {
    const location = this.pendingLocation;
    this.pendingLocation = undefined;
    if (location !== undefined) { this.onLocationRestored(); }
    return location;
  }

  private restoreRequestedLocation(): void {
    if (!this.active) { return; }
    const location = this.takePendingLocation();
    if (location === undefined) { return; }
    const row = location.taskId ? this.taskById(location.taskId) : undefined;
    if (row !== undefined) {
      if (location.records === true) { this.taskAction('history', row); }
      else { this.chooseEditor(row); }
    }
  }

  private openWebLocation(): void {
    const id = this.detailId();
    const taskId = id && this.taskById(id) !== undefined ? id : undefined;
    this.onWeb({ filter: this.filter, query: this.search, taskId: taskId,
      records: taskId ? this.historyId === taskId : undefined });
  }

  private reportRoute(): void {
    if (!this.active || this.routeTimer !== -1) { return; }
    this.routeTimer = setTimeout((): void => {
      this.routeTimer = -1;
      if (!this.active || this.pendingLocation !== undefined) { return; }
      const id = this.detailId();
      const route: DesktopScheduleLocation = { filter: this.filter,
        taskId: id || undefined, records: id ? this.historyId === id : undefined };
      this.onRouteChange(route);
    }, 0);
  }

  aboutToDisappear(): void {
    clearTimeout(this.routeTimer);
    this.routeTimer = -1;
    this.active = false;
    this.searchRevision++;
    this.takePendingLocation();
    this.stopCatalog?.();
    this.stopCatalog = undefined;
    this.closeConfirm();
  }

  private async invoke(endpoint: string, payload: Record<string, Object | null> = {}): Promise<RpcResult | undefined> {
    if (this.host === undefined || this.busy) {
      return undefined;
    }
    this.busy = true;
    this.status = '';
    this.failureCode = '';
    let result: RpcResult;
    try {
      result = await this.host.call(endpoint, payload);
    } catch (_) {
      if (this.active) {
        this.busy = false;
        this.status = $r('app.string.desktop_schedule_error_host_failed');
      }
      return undefined;
    }
    if (!this.active) {
      return undefined;
    }
    this.busy = false;
    this.failureCode = result.error?.code || getString(result.value, 'code') || '';
    this.status = desktopHostProblem(result);
    return this.status === '' ? result : undefined;
  }

  private async refresh(): Promise<boolean> { return await this.catalog?.refresh() ?? false; }

  private taskById(id: string): Object | undefined {
    return this.tasks.find((row: Object): boolean => getString(row, 'id') === id);
  }

  private refilter(): void {
    const revision = ++this.searchRevision;
    if (this.orderedSource !== this.tasks || this.orderedFilter !== this.filter) {
      this.orderedSource = this.tasks;
      this.orderedFilter = this.filter;
      this.orderedRows = desktopScheduleRows(this.tasks, this.filter);
      this.searchIndex = undefined;
    }
    const query = this.search;
    const ordered = this.orderedRows;
    this.searchPending = false;
    this.searchFailed = false;
    if (!query.trim() || ordered.length === 0) {
      this.rows = ordered;
    } else if (this.searchIndex !== undefined) {
      this.rows = this.searchIndex(query).map((position: number): Object => ordered[position]);
    } else {
      this.rows = [];
      this.searchPending = true;
      loadDesktopPluginComponentSearch().then((create: DesktopPluginComponentSearchFactory): void => {
        if (!this.active || revision !== this.searchRevision) { return; }
        const index = create(ordered.map(desktopScheduleSearchKeys));
        this.searchIndex = index;
        this.rows = index(query).map((position: number): Object => ordered[position]);
        this.searchPending = false;
      }).catch((): void => {
        if (!this.active || revision !== this.searchRevision) { return; }
        this.searchPending = false;
        this.searchFailed = true;
      });
    }
  }

  private changeSearch(text: string): void {
    if (text === this.search) { return; }
    this.takePendingLocation();
    this.search = text;
    this.refilter();
  }

  private catalogActions(): MenuElement[] {
    return [{ value: $r('app.string.desktop_schedule_clear'), enabled: !this.catalogLoading,
      action: (): void => { this.confirmDelete(); } }];
  }

  private openDraft(prompt: Resource): void {
    if (this.active && !this.busy && !this.draftBusy) {
      this.takePendingLocation();
      this.onDraft(prompt);
    }
  }

  private creationActions(): MenuElement[] {
    return [
      { value: $r('app.string.desktop_schedule_creation_create_chat'), icon: $r('app.media.dsh_reference_session'),
        action: (): void => { this.openDraft($r('app.string.desktop_schedule_creation_create_prompt')); } },
      { value: $r('app.string.desktop_schedule_creation_manual'), icon: $r('app.media.dsh_dock_edit'),
        action: (): void => { this.chooseEditor(); } }
    ];
  }

  private emptyTitle(): Resource {
    if (this.search.trim()) { return $r('app.string.desktop_schedule_creation_search_empty'); }
    if (this.filter === 'active') { return $r('app.string.desktop_schedule_creation_empty_active'); }
    if (this.filter === 'paused') { return $r('app.string.desktop_schedule_creation_empty_paused'); }
    if (this.filter === 'ended') { return $r('app.string.desktop_schedule_creation_empty_ended'); }
    return $r('app.string.desktop_schedule_creation_empty_all');
  }

  private endedCount(): number {
    return this.tasks.filter((row: Object): boolean => getString(row, 'status') === 'ended').length;
  }

  private statusLabel(value: string): Resource {
    if (value === 'active') { return $r('app.string.desktop_schedule_active'); }
    if (value === 'paused') { return $r('app.string.desktop_schedule_paused'); }
    if (value === 'ended') { return $r('app.string.desktop_schedule_ended'); }
    return $r('app.string.desktop_schedule_all');
  }

  private hasDetail(): boolean { return this.editing || !!this.historyId; }

  private detailId(): string { return this.historyId || this.editId; }

  /** 当前详情对应的目录行；新建草稿还没有目录行，返回 undefined。 */
  private detailRow(): Object | undefined {
    const id = this.detailId();
    return id.length > 0 ? this.taskById(id) : undefined;
  }

  /** WebUI 的两栏：详情 flex 0 0 47%，列表吃剩下的 53%，≤760 只留详情（CSS:505、:1403-1413）。 */
  private splitPane(): boolean { return this.hasDetail() && this.paneWidth >= 760; }

  private executionActive(row?: Object): boolean {
    return getBoolean(row, 'executionActive') === true;
  }

  /**
   * WebUI TaskDetail.tsx:247-260 的运行门控：执行中、最小运行间隔未满、有未保存修改、
   * 目录未就绪时「立即执行」不可用；本轮只做禁用，未满间隔的说明文案需要新资源键。
   */
  private runHeld(row?: Object): boolean {
    if (row === undefined || this.busy || !this.catalogReady || this.hasDraftChanges() || this.executionActive(row)) {
      return true;
    }
    const end = Date.parse(getString(row, 'deliveryFloorEndsAt') ?? '');
    return Number.isFinite(end) && end > Date.now();
  }

  private detailToggleEnabled(row?: Object): boolean {
    return row !== undefined && !this.busy && !this.hasDraftChanges() && !this.executionActive(row) &&
      getString(row, 'status') !== 'ended' && this.catalogReady;
  }

  private storedTitle(): string {
    return getString(this.detailRow(), 'title') ?? this.title;
  }

  /**
   * 详情头部：active 行给下次运行的绝对时间，其余状态改显状态词
   * （TaskDetail.tsx:365-369）；「下次运行」前缀与相对时间是资源键，本轮未落。
   */
  private headLine(): ResourceStr {
    const row = this.detailRow();
    if (row === undefined) { return ''; }
    const status = getString(row, 'status') ?? '';
    return status === 'active' ? formatTime(desktopScheduleNextTime(row)) : this.statusLabel(status);
  }

  private closeDetail(): void {
    this.editing = false;
    this.historyId = '';
    this.editId = '';
    this.conflict = false;
    this.status = '';
  }

  private chooseEditor(row?: Object): void {
    this.takePendingLocation();
    this.historyId = '';
    this.status = '';
    this.conflict = false;
    this.editId = getString(row, 'id') ?? '';
    this.revision = getString(row, 'updatedAt') ?? '';
    this.title = getString(row, 'title') ?? '';
    this.prompt = getString(row, 'prompt') ?? '';
    this.kind = getString(row, 'kind') ?? 'after';
    this.rule = '';
    this.time = getString(row, 'time') ?? '';
    this.zone = getString(row, 'timeZone') ?? 'Asia/Shanghai';
    this.weekday = [];
    const days = getArray(row, 'weekdays') ?? [];
    for (let day = 1; day <= 7; day++) {
      if (days.includes(day)) {
        this.weekday.push(day);
      }
    }
    if (this.kind === 'at') {
      const instant = getString(row, 'scheduledAt') ?? '';
      this.rule = instant.slice(0, 10);
      this.time = instant.slice(11, 19);
      this.zone = 'UTC';
    } else if (this.kind === 'after' || this.kind === 'every') {
      this.rule = String((getNumber(row, this.kind === 'after' ? 'afterSeconds' : 'everySeconds') ?? 3600) / 60);
    } else if (this.kind === 'cron') {
      this.rule = getString(row, 'expression') ?? '';
    } else if (this.kind === 'rrule') {
      this.rule = getString(row, 'rrule') ?? '';
    } else {
      this.rule = this.time;
    }
    const target = getRecord(row, 'target');
    const create = getRecord(target, 'create');
    this.targetKind = getString(target, 'kind') ?? 'new_once';
    this.targetSession = this.targetKind === 'session' ? getString(target, 'sessionId') ?? '' : this.sessionId;
    this.cwd = getString(create, 'cwd') ?? (row === undefined ? this.workspacePath : '');
    this.preset = getString(create, 'agentPreset') ?? '';
    this.originalTitle = this.title;
    this.originalPrompt = this.prompt;
    this.originalKind = this.kind;
    this.originalRule = this.rule;
    this.originalTime = this.time;
    this.originalZone = this.zone;
    this.originalWeekdays = this.weekday.join(',');
    this.originalTarget = this.targetKind;
    this.originalSession = this.targetSession;
    this.originalDirectory = this.cwd;
    this.originalPreset = this.preset;
    this.editing = true;
  }

  private timing(): Record<string, Object> | undefined {
    const kind = this.kind;
    const rule = this.rule.trim();
    const zone = this.zone.trim();
    const value: Record<string, Object> = { 'kind': kind };
    if (kind === 'after' || kind === 'every') {
      const seconds = Math.round(Number(rule) * 60);
      if (!Number.isSafeInteger(seconds) || seconds < (kind === 'every' ? 60 : 1)) {
        return undefined;
      }
      value[kind === 'after' ? 'after_seconds' : 'every_seconds'] = seconds;
    } else if (kind === 'at' || kind === 'daily' || kind === 'weekly') {
      const raw = kind === 'at' ? this.time.trim() : rule;
      const time = raw.length === 5 ? raw + ':00' : raw;
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?$/.test(time) || zone.length === 0) {
        return undefined;
      }
      const local: Record<string, Object> = { 'time': time, 'time_zone': zone };
      if (kind === 'at') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(rule)) {
          return undefined;
        }
        local['date'] = rule;
      }
      if (kind === 'weekly') {
        if (this.weekday.length === 0) {
          return undefined;
        }
        local['weekdays'] = this.weekday;
      }
      value[kind] = local;
    } else if (kind === 'cron') {
      if (rule.split(/\s+/).length !== 5 || zone.length === 0) {
        return undefined;
      }
      const timing: Record<string, Object> = { 'expression': rule, 'time_zone': zone };
      value['cron'] = timing;
    } else {
      if (rule.length === 0) {
        return undefined;
      }
      value['rrule'] = rule;
    }
    return value;
  }

  private target(): Record<string, Object> {
    const result: Record<string, Object> = { 'kind': this.targetKind };
    if (this.targetKind === 'session') {
      result['sessionId'] = this.targetSession.trim();
    } else {
      const create: Record<string, Object> = {};
      if (this.cwd.trim().length > 0) {
        create['cwd'] = this.cwd.trim();
      }
      if (this.preset.trim().length > 0) {
        create['agentPreset'] = this.preset.trim();
      }
      result['create'] = create;
    }
    return result;
  }

  private async save(): Promise<void> {
    const title = this.title.trim();
    const prompt = this.prompt.trim();
    if (title.length === 0 || prompt.length === 0 ||
      (this.targetKind === 'session' && this.targetSession.trim().length === 0)) {
      this.status = $r('app.string.desktop_schedule_error_required_fields');
      return;
    }
    const patch: Record<string, Object> = {};
    if (!this.editId || this.originalTitle !== this.title) { patch['title'] = title; }
    if (!this.editId || this.originalPrompt !== this.prompt) { patch['prompt'] = prompt; }
    if (!this.editId || this.timingChanged()) {
      const timing = this.timing();
      if (timing === undefined) {
        this.status = $r('app.string.desktop_schedule_error_bad_timing');
        return;
      }
      patch['timing'] = timing;
    }
    if (!this.editId || this.targetChanged()) {
      patch['target'] = this.target();
    }
    if (Object.keys(patch).length === 0) { return; }
    const request: Record<string, Object | null> = {
      'id': this.editId, 'action': 'update', 'patch': patch, 'expectedUpdatedAt': this.revision || null
    };
    const result = this.editId.length === 0 ? await this.invoke('schedule/create', patch) :
      await this.invoke('schedule/edit', request);
    if (result !== undefined) {
      const created = this.editId.length === 0;
      const savedId = this.editId || getString(result.value, 'id') || getString(getRecord(result.value, 'task'), 'id') || '';
      this.closeDetail();
      // 新建成功后回到「全部」并清空搜索，否则在「已结束」筛选或带搜索串时新任务不可见
      // （TaskManagerPage.tsx:346 的 onCreated）。
      if (created) {
        this.search = '';
        this.filter = 'all';
        this.refilter();
      }
      if (await this.refresh() && this.active && savedId) {
        const row = this.taskById(savedId);
        if (row !== undefined) { this.chooseEditor(row); }
      }
    } else if (this.active && this.failureCode === 'schedule_conflict') {
      this.conflict = true;
    }
  }

  private timingChanged(): boolean {
    return this.originalKind !== this.kind || this.originalRule !== this.rule ||
      this.originalTime !== this.time || this.originalZone !== this.zone || this.originalWeekdays !== this.weekday.join(',');
  }

  private hasDraftChanges(): boolean {
    return this.editing && (this.title !== this.originalTitle || this.prompt !== this.originalPrompt ||
      this.timingChanged() || this.targetChanged());
  }

  private targetChanged(): boolean {
    return this.targetKind !== this.originalTarget || this.targetSession !== this.originalSession ||
      this.cwd !== this.originalDirectory || this.preset !== this.originalPreset;
  }

  private async rebaseDraft(): Promise<void> {
    const id = this.editId;
    if (!id || !this.catalog || this.busy) { return; }
    this.busy = true;
    try {
      if (!(await this.refresh()) || !this.active || id !== this.editId) { return; }
      const row = this.taskById(id);
      if (row === undefined) {
        this.status = $r('app.string.desktop_schedule_error_task_gone');
        return;
      }
      const title = this.title !== this.originalTitle ? this.title : undefined;
      const prompt = this.prompt !== this.originalPrompt ? this.prompt : undefined;
      const timingChanged = this.timingChanged();
      const targetChanged = this.targetChanged();
      const kind = this.kind;
      const rule = this.rule;
      const time = this.time;
      const zone = this.zone;
      const weekdays = this.weekday;
      const target = this.targetKind;
      const session = this.targetSession;
      const cwd = this.cwd;
      const preset = this.preset;
      this.chooseEditor(row);
      if (title !== undefined) { this.title = title; }
      if (prompt !== undefined) { this.prompt = prompt; }
      if (timingChanged) {
        this.kind = kind;
        this.rule = rule;
        this.time = time;
        this.zone = zone;
        this.weekday = weekdays;
      }
      if (targetChanged) {
        this.targetKind = target;
        this.targetSession = session;
        this.cwd = cwd;
        this.preset = preset;
      }
      this.status = '';
    } finally {
      if (this.active) { this.busy = false; }
    }
  }

  private async taskAction(action: string, row: Object): Promise<void> {
    const id = getString(row, 'id') ?? '';
    if (id.length === 0) {
      return;
    }
    if (action === 'history') {
      if (this.editId !== id) { this.chooseEditor(row); }
      this.historyId = id;
      this.deliveries = [];
      this.nextBefore = '';
      await this.history(false);
      return;
    }
    const payload: Record<string, Object | null> = { 'id': id };
    if (action !== 'run') {
      payload['expectedUpdatedAt'] = getString(row, 'updatedAt') ?? null;
      payload['action'] = action === 'delete' ? 'delete' : 'update';
      if (action !== 'delete') {
        const patch: Record<string, Object> = { 'active': action === 'resume' };
        payload['patch'] = patch;
      }
    }
    const result = await this.invoke(action === 'run' ? 'schedule/run' : 'schedule/edit', payload);
    if (result !== undefined) {
      if (action === 'delete' && this.detailId() === id) { this.closeDetail(); }
      await this.refresh();
    }
  }

  private async history(append: boolean): Promise<void> {
    const id = this.historyId;
    const query: Record<string, Object> = { 'id': id, 'limit': 20 };
    if (append) {
      query['before'] = this.nextBefore;
    }
    const result = await this.invoke('schedule/history', query);
    if (append && this.failureCode === 'delivery_cursor_not_found' && this.active && this.historyId === id) {
      this.nextBefore = '';
      await this.history(false);
      return;
    }
    if (result !== undefined && this.historyId === id) {
      const records = getArray(result.value, 'records') ?? [];
      this.deliveries = append ? [...this.deliveries, ...records] : records;
      this.nextBefore = getString(result.value, 'nextBefore') ?? '';
    }
  }

  private closeConfirm(): void {
    const id = this.confirmId;
    this.confirmVersion++;
    this.confirmId = -1;
    if (id >= 0) { this.getUIContext().getPromptAction().closeCustomDialog(id); }
  }

  private async deleteConfirmed(row?: Object): Promise<void> {
    if (row !== undefined) { await this.taskAction('delete', row); return; }
    const result = await this.invoke('schedule/deleteInactive');
    const count = getNumber(result?.value, 'deleted');
    if (result !== undefined && count !== undefined && Number.isSafeInteger(count) && count >= 0) {
      await this.refresh();
      if (this.active) { this.status = this.formatCleared(count); }
    } else if (result !== undefined) {
      this.status = $r('app.string.desktop_schedule_error_clear_unconfirmed');
    }
  }

  private formatCleared(count: number): string {
    const manager = this.getUIContext().getHostContext()?.resourceManager;
    return manager?.getStringSync($r('app.string.desktop_schedule_cleared').id, count) ?? String(count);
  }

  @Builder
  private DeleteDialog(row?: Object) {
    Column({ space: 12 }) {
      Text(row === undefined ? $r('app.string.desktop_schedule_clear') : $r('app.string.desktop_schedule_delete'))
        .width('100%').fontSize(18).lineHeight(26).fontWeight(600)
      Text(row === undefined ? $r('app.string.desktop_schedule_clear_message', this.endedCount()) :
        (getString(row, 'title') ?? '')).width('100%').fontSize(14)
      // WebUI 的删除确认在标题/说明之外再放一段指令节选，3 行截断（TaskDetail.tsx:439、CSS:1363-1385）。
      if (row !== undefined) {
        Text(getString(row, 'prompt') ?? '').width('100%').fontSize(13).lineHeight(22).maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).fontColor($r('sys.color.font_secondary'))
      }
      Row({ space: 10 }) {
        Button($r('app.string.desktop_schedule_cancel'), { buttonStyle: ButtonStyleMode.TEXTUAL })
          .key('desktopScheduleDeleteCancel').onClick((): void => { this.closeConfirm(); })
        // WebUI Modal 的破坏性动作是 outline 描边红字，不是实底红（CSS:1360-1366）。
        Button(row === undefined ? $r('app.string.desktop_schedule_clear_action') : $r('app.string.desktop_schedule_delete_action'),
          { buttonStyle: ButtonStyleMode.NORMAL })
          .key('desktopScheduleDeleteConfirm').backgroundColor(Color.Transparent)
          .fontColor($r('app.color.workspace_status_error'))
          .border({ width: 0.5, color: $r('app.color.workspace_status_error'), radius: 12 }).onClick((): void => {
            this.closeConfirm();
            this.deleteConfirmed(row);
          })
      }.width('100%').justifyContent(FlexAlign.End)
    }.key('desktopScheduleClearConfirm').width('100%').padding(20).alignItems(HorizontalAlign.Start)
  }

  private async confirmDelete(row?: Object): Promise<void> {
    if (!this.active || this.busy || this.catalogLoading || this.confirmOpening || this.confirmId >= 0) { return; }
    const prompt = this.getUIContext().getPromptAction();
    const material = dialogMaterial();
    const version = ++this.confirmVersion;
    this.confirmOpening = true;
    try {
      const id = await prompt.openCustomDialog({ builder: (): void => { this.DeleteDialog(row); },
        width: 420, alignment: DialogAlignment.Center, autoCancel: true, systemMaterial: material,
        backgroundColor: material === undefined ? $r('app.color.workspace_panel') : undefined, cornerRadius: 20,
        onDidDisappear: (): void => { if (version === this.confirmVersion) { this.confirmId = -1; } }
      });
      if (this.active && version === this.confirmVersion) { this.confirmId = id; }
      else { prompt.closeCustomDialog(id); }
    } catch (_) {
      if (this.active) { this.status = $r('app.string.desktop_schedule_error_dialog_failed'); }
    } finally { this.confirmOpening = false; }
  }

  // WebUI TaskManagerPage.tsx:262-266 + TaskMenu.module.css:132-146：行自带 14 图标，删除走 danger，
  // history/pause 各起一组（separatorBefore）。
  private rowActions(row: Object): DesktopMenuEntry[] {
    const status = getString(row, 'status');
    const actions: DesktopMenuEntry[] = [
      { value: $r('app.string.desktop_schedule_action_edit'), icon: $r('app.media.dsh_dock_edit'),
        'action': (): void => { this.chooseEditor(row); } },
      { value: $r('app.string.desktop_schedule_action_run'), icon: $r('app.media.dsh_dock_play'),
        'action': (): void => { this.taskAction('run', row); } },
      { value: $r('app.string.desktop_schedule_action_history'), icon: $r('app.media.dsh_clock_outline'),
        separatorBefore: true, 'action': (): void => { this.taskAction('history', row); } }
    ];
    if (status !== 'ended') {
      actions.push({ value: status === 'active' ? $r('app.string.desktop_schedule_action_pause') : $r('app.string.desktop_schedule_action_resume'),
        icon: status === 'active' ? $r('app.media.dsh_dock_pause') : $r('app.media.dsh_dock_play'),
        separatorBefore: true, 'action': (): void => {
          this.taskAction(status === 'active' ? 'pause' : 'resume', row);
        } });
    }
    actions.push({ value: $r('app.string.desktop_schedule_delete_action'), icon: $r('app.media.dsh_dock_trash'),
      danger: true, separatorBefore: true, 'action': (): void => { this.confirmDelete(row); } });
    return actions;
  }

  // WebUI TaskDetail.tsx:336-354：详情头部右侧的「⋯」只有「立即执行」与「删除任务」两条，
  // 运行受最小运行间隔/执行中/未保存修改/目录就绪约束。
  private detailActions(row?: Object): DesktopMenuEntry[] {
    return [
      { value: $r('app.string.desktop_schedule_action_run'), icon: $r('app.media.dsh_dock_play'),
        enabled: !this.runHeld(row), 'action': (): void => {
          if (row !== undefined) { this.taskAction('run', row); }
        } },
      { value: $r('app.string.desktop_schedule_delete_action'), icon: $r('app.media.dsh_dock_trash'),
        danger: true, separatorBefore: true,
        enabled: row !== undefined && !this.busy && !this.hasDraftChanges() && !this.executionActive(row),
        'action': (): void => {
          if (row !== undefined) { this.confirmDelete(row); }
        } }
    ];
  }

  @Builder
  private DetailMore(row?: Object) {
    Menu() {
      DesktopMenuRows(this.detailActions(row), 'desktopScheduleDetailMenu-', (index: number): void => {
        this.detailActions(row)[index]?.action();
      })
    }
    .width(Math.min(240, Math.max(144, this.paneWidth - 24)))
  }

  // WebUI 的 .detailActions：28×28 纯图标按钮，间距 8、右缘比 gutter 多 8（CSS:662-677）。
  @Builder
  private DetailActions(row?: Object) {
    Row({ space: 8 }) {
      if (row !== undefined) {
        Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
          Image(getString(row, 'status') === 'active' ? $r('app.media.dsh_dock_pause') : $r('app.media.dsh_dock_play'))
            .width(16).height(16).supportSvg2(true).accessibilityLevel('no')
        }.key('desktopScheduleDetailToggle').width(28).height(28).padding(0).focusOnTouch(false)
          .accessibilityText(getString(row, 'status') === 'active' ? $r('app.string.desktop_schedule_action_pause') :
            $r('app.string.desktop_schedule_action_resume'))
          .enabled(this.detailToggleEnabled(row)).onClick((): void => {
            this.taskAction(getString(row, 'status') === 'active' ? 'pause' : 'resume', row);
          })
        Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
          Image($r('app.media.dsh_session_ellipsis')).width(16).height(16).supportSvg2(true).accessibilityLevel('no')
        }.key('desktopScheduleDetailMore').width(28).height(28).padding(0).focusOnTouch(false)
          .accessibilityText($r('app.string.desktop_schedule_task_options'))
          .bindMenu(this.DetailMore(row), desktopMenuOptions(Placement.BottomRight))
      }
      // WebUI 的关闭也是这一组里的 28×28 图标按钮（aria「关闭详情」），此前是占满 44 高的 13 号文字按钮
      // （TaskDetail.tsx:355-357、CSS:671-677）。
      Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
        Image($r('app.media.dsh_dock_close')).width(16).height(16).supportSvg2(true).accessibilityLevel('no')
      }.key('desktopScheduleCloseDetail').width(28).height(28).padding(0).focusOnTouch(false)
        .accessibilityText($r('app.string.desktop_schedule_close'))
        .enabled(!this.busy).onClick((): void => { this.closeDetail(); })
    }.margin({ right: -8 })
  }

  @Builder
  private RowMenu(row: Object) {
    Menu() {
      DesktopMenuRows(this.rowActions(row), 'desktopScheduleRowMenu-', (index: number): void => {
        const actions = this.rowActions(row);
        actions[index]?.action();
      })
    }
    .width(Math.min(240, Math.max(144, this.paneWidth - 24)))
  }

  // WebUI 的规则页最前面是任务名 h2（20/28/500）与下面 13/20 的下次运行行，间 4、下留 20
  // （TaskDetail.tsx:365-369、CSS:569-601）。此前滚动区第一项直接是 14 号的「编辑任务/新建」。
  @Builder
  private DetailHead() {
    Column({ space: 0 }) {
      Text(this.storedTitle()).width('100%').fontSize(20).lineHeight(28).fontWeight(FontWeight.Medium)
        .fontColor($r('sys.color.font_primary')).padding({ top: 2, bottom: 2 })
      Text(this.headLine()).width('100%').fontSize(13).lineHeight(20).maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .fontColor($r('sys.color.font_tertiary')).margin({ top: 4, bottom: 12 })
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private Editor() {
    // E2 D-H5：字段列 gap 20（TaskManagerPage.module.css:137 .taskEditor）；标题 14/500（:620 .createTitle）。
    Column({ space: 20 }) {
      Text(this.editId.length > 0 ? $r('app.string.desktop_schedule_editor_edit') : $r('app.string.desktop_schedule_new'))
        .fontSize(14).fontWeight(500)
      // E2 D-H5：字段 = 14 号 label + 8 间隙（TaskManagerPage.module.css:138-139 .editorField）。
      Column({ space: 8 }) {
        Text($r('app.string.desktop_schedule_field_title')).fontSize(14)
        TextInput({ text: this.title, placeholder: $r('app.string.desktop_schedule_field_title') })
          .key('desktopScheduleTitle').maxLength(120).enabled(!this.busy)
          .onChange((value: string): void => { this.title = value; })
      }.width('100%').alignItems(HorizontalAlign.Start)
      Column({ space: 8 }) {
        Text($r('app.string.desktop_schedule_field_prompt')).fontSize(14)
        // E2 D-H5：指令框 112（可长到 160）/12 内距/0.5 描边/r16/14-24（TaskManagerPage.module.css:1104-1140 .instruction）。
        TextArea({ text: this.prompt, placeholder: $r('app.string.desktop_schedule_field_prompt') })
          .key('desktopSchedulePrompt').width('100%').constraintSize({ minHeight: 112, maxHeight: 160 })
          .padding(12).borderRadius(16).border({ width: 0.5, color: $r('app.color.workspace_border') })
          .backgroundColor($r('app.color.workspace_canvas')).fontSize(14).lineHeight(24).enabled(!this.busy)
          .onChange((value: string): void => { this.prompt = value; })
      }.width('100%').alignItems(HorizontalAlign.Start)
      Column({ space: 8 }) {
        Text($r('app.string.desktop_schedule_rule_fallback')).fontSize(14)
        Button(RULES.find((row: ScheduleRuleChoice): boolean => row.id === this.kind)?.title ?? $r('app.string.desktop_schedule_rule_fallback'),
          { buttonStyle: ButtonStyleMode.TEXTUAL })
          .key('desktopScheduleRulePicker')
          .bindMenu(RULES.map((row: ScheduleRuleChoice): MenuElement => {
            return { value: row.title, 'action': (): void => {
              if (this.kind !== row.id) {
                this.kind = row.id;
                this.rule = '';
              }
            } };
          }), desktopMenuOptions(Placement.BottomLeft))
        if (this.kind === 'rrule') {
          TextArea({ text: this.rule, placeholder: $r('app.string.desktop_schedule_rrule_placeholder') }).height(86)
            .onChange((value: string): void => { this.rule = value; })
        } else {
          TextInput({ text: this.rule,
            placeholder: RULES.find((row: ScheduleRuleChoice): boolean => row.id === this.kind)?.placeholder ?? '' })
            .onChange((value: string): void => { this.rule = value; })
        }
        if (this.kind === 'at') {
          TextInput({ text: this.time, placeholder: $r('app.string.desktop_schedule_field_time') })
            .onChange((value: string): void => { this.time = value; })
        }
        if (this.kind === 'at' || this.kind === 'daily' || this.kind === 'weekly' || this.kind === 'cron') {
          TextInput({ text: this.zone, placeholder: $r('app.string.desktop_schedule_zone_placeholder') })
            .onChange((value: string): void => { this.zone = value; })
        }
        if (this.kind === 'weekly') {
          Row({ space: 6 }) {
            ForEach([1, 2, 3, 4, 5, 6, 7], (day: number) => {
              Button(WEEKDAYS[day - 1], {
                buttonStyle: this.weekday.includes(day) ? ButtonStyleMode.NORMAL : ButtonStyleMode.TEXTUAL
              }).onClick((): void => {
                this.weekday = this.weekday.includes(day) ?
                  this.weekday.filter((value: number): boolean => value !== day) : [...this.weekday, day];
              })
            }, (day: number): string => '' + day)
          }
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
      Column({ space: 8 }) {
        Text($r('app.string.desktop_schedule_target_fallback')).fontSize(14)
        Button(TARGETS.find((row: ScheduleRuleChoice): boolean => row.id === this.targetKind)?.title ?? $r('app.string.desktop_schedule_target_fallback'),
          { buttonStyle: ButtonStyleMode.TEXTUAL })
          .key('desktopScheduleTargetPicker')
          .bindMenu(TARGETS.map((row: ScheduleRuleChoice): MenuElement => {
            return { value: row.title, 'action': (): void => { this.targetKind = row.id; } };
          }), desktopMenuOptions(Placement.BottomLeft))
        if (this.targetKind === 'session') {
          TextInput({ text: this.targetSession, placeholder: $r('app.string.desktop_schedule_field_session') })
            .onChange((value: string): void => { this.targetSession = value; })
        } else {
          TextInput({ text: this.cwd, placeholder: $r('app.string.desktop_schedule_field_cwd') })
            .onChange((value: string): void => { this.cwd = value; })
          TextInput({ text: this.preset, placeholder: $r('app.string.desktop_schedule_field_preset') })
            .onChange((value: string): void => { this.preset = value; })
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private SaveFooter() {
    // E2 D-M12：保存区是独立底栏——20/24 内距、0.5 上描边、右对齐、按钮 32 高 13 号
    // （TaskManagerPage.module.css:1295-1310 .saveFooter + .saveFooter > button{height:32; font-size:13}）。
    Row({ space: 8 }) {
      // WebUI 的保存只在 dirty 时可点（TaskDetail.tsx:415-419），此前恒可点、非 dirty 时点了没副作用。
      Button($r('app.string.desktop_schedule_save')).key('desktopScheduleSave').height(32).fontSize(13)
        .enabled(!this.busy && !this.conflict && this.hasDraftChanges()).onClick((): void => { this.save(); })
      if (this.conflict) {
        Button($r('app.string.desktop_schedule_rebase'), { buttonStyle: ButtonStyleMode.TEXTUAL }).height(32).fontSize(13)
          .key('desktopScheduleRebase').enabled(!this.busy).onClick((): void => { this.rebaseDraft(); })
      }
      Button($r('app.string.desktop_schedule_cancel'), { buttonStyle: ButtonStyleMode.TEXTUAL }).height(32).fontSize(13)
        .enabled(!this.busy).onClick((): void => { this.closeDetail(); })
    }.width('100%').justifyContent(FlexAlign.End).padding({ left: 24, right: 24, top: 20, bottom: 20 })
      .borderWidth({ top: 0.5 }).borderColor($r('app.color.workspace_border'))
  }

  @Builder
  private History() {
    if (!this.busy && this.deliveries.length === 0) {
      Text($r('app.string.desktop_schedule_history_empty')).fontColor($r('sys.color.font_secondary'))
    }
    ForEach(this.deliveries, (record: Object, index: number) => {
      // WebUI 的投递行（DeliveryHistory.tsx:159-169、CSS:1150-1245）：时钟 glyph 自成一列、
      // 时间 14/22 500、会话按钮与时间同一行、提示词 13/22 两行截断；行是左右 8 + 上下 14、圆角 16。
      Row({ space: 12 }) {
        Image($r('app.media.dsh_clock_outline')).width(16).height(16).objectFit(ImageFit.Contain)
          .margin({ top: 6 }).accessibilityLevel('no')
        Column({ space: 0 }) {
          Row({ space: 10 }) {
            Text(formatTime(getString(record, 'deliveredAt') ?? '')).fontSize(14).lineHeight(22)
              .fontWeight(FontWeight.Medium)
            if (getString(record, 'targetSessionId')) {
              Button($r('app.string.desktop_schedule_open_session'), { buttonStyle: ButtonStyleMode.TEXTUAL }).onClick((): void => {
                this.onOpenSession(getString(record, 'targetSessionId') ?? '');
              })
            }
          }.width('100%')
          if (getString(record, 'prompt')) {
            Text(getString(record, 'prompt')).width('100%').fontSize(13).lineHeight(22).maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).fontColor($r('sys.color.font_tertiary'))
              .margin({ top: 6 })
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start).padding({ top: 2, bottom: 2 })
      }
      .width('100%').padding({ left: 8, right: 8, top: index === 0 ? 0 : 14, bottom: 14 }).borderRadius(16)
    }, (record: Object): string => getString(record, 'messageId') ?? '')
    if (this.nextBefore.length > 0) {
      Button($r('app.string.desktop_schedule_load_earlier'), { buttonStyle: ButtonStyleMode.TEXTUAL }).enabled(!this.busy)
        .onClick((): void => { this.history(true); })
    }
  }

  @Builder
  private Task(row: Object) {
    // WebUI 的 .row 是 padding 8、radius lg(16)、高度自适应（TaskManagerPage.module.css:309-320）；
    // 标题 500 权重 + 23px 行距（.rowTitle），摘要与元信息都是 13/21（.rowSummary / .metadata）。
    Row({ space: 12 }) {
      Button({ buttonStyle: ButtonStyleMode.TEXTUAL }) {
        Row({ space: 12 }) {
          // E2 D-L4：行首 16×20 时钟 glyph、上留 2（TaskManagerPage.module.css:328-334 .rowGlyph；
          // TSX 用 IconClockOutlineRegular，对应本仓库 dsh_clock_outline，线色沿用 svg 自带的 caption 灰）。
          Image($r('app.media.dsh_clock_outline')).width(16).height(20).margin({ top: 2 })
            .objectFit(ImageFit.Contain).accessibilityLevel('no')
          Column({ space: 0 }) {
            Text(getString(row, 'title') || getString(row, 'prompt') || '').width('100%').fontSize(14).lineHeight(23)
              .fontWeight(FontWeight.Medium).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(getString(row, 'prompt') ?? '').width('100%').fontSize(13).lineHeight(21).maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).fontColor($r('sys.color.font_tertiary')).margin({ top: 2 })
            // E2 D-L2：元信息之间是同一行的「 · 」分隔（TaskManagerPage.module.css:364-374 .metadata + ::before
            // content:' · '; padding:0 2px），不再用 7 的容器间距。
            // 状态词只在非 active 行出现（TaskManagerPage.tsx:323-332）；频率与
            // 「下次计划时间：」前缀、相对时间都还没有现成 desktop_* 键，本轮只落条件与去秒。
            Row() {
              if (getString(row, 'status') !== 'active') {
                Text(this.statusLabel(getString(row, 'status') ?? '')).fontSize(13).lineHeight(21)
                  .fontColor($r('sys.color.font_tertiary'))
                Text('·').fontSize(13).lineHeight(21).fontColor($r('sys.color.font_tertiary')).padding({ left: 4, right: 4 })
              }
              Text(formatTime(desktopScheduleNextTime(row))).fontSize(13).lineHeight(21).maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .fontColor($r('sys.color.font_tertiary')).layoutWeight(1)
            }.width('100%')
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        // E2 D-L3：行内容与 WebUI 一样左对齐到行首（.row align-items:flex-start，:309-320）。
        }.width('100%').alignItems(VerticalAlign.Top)
      }.key('desktopScheduleTask-' + (getString(row, 'id') ?? '')).layoutWeight(1).borderRadius(16)
        .accessibilitySelected(this.detailId() === getString(row, 'id')).enabled(!this.busy)
        .onClick((): void => { this.chooseEditor(row); })
      Button({ buttonStyle: ButtonStyleMode.TEXTUAL }) {
        Image($r('app.media.dsh_session_ellipsis')).width(16).height(16).supportSvg2(true).accessibilityLevel('no')
      }.key('desktopScheduleTaskMenu-' + (getString(row, 'id') ?? '')).width(32).height(32).padding(0)
        .accessibilityText($r('app.string.desktop_schedule_task_options')).enabled(!this.busy)
        .bindMenu(this.RowMenu(row), desktopMenuOptions(Placement.BottomRight))
    // E2 D-L3：行本身透明（TaskManagerPage.module.css:309-320 .row 无底色），选中才铺一层淡底
    // （:376-378 .selectedRow = interactive-bg-hover 6%/8%，原生无这一档，取最近的一档 workspace_selection）。
    }.width('100%').padding(8).borderRadius(16)
      .backgroundColor(this.detailId() === getString(row, 'id') ? $r('app.color.workspace_selection') : Color.Transparent)
  }

  @Builder
  private EmptyCatalog() {
    // E2 D-M11：空态 48/20 内距、图下 12、标题下 8、按钮上 16、按钮回到 md 档 36/r12（TaskManagerPage.module.css:
    // :455-463 .empty、:472-480 标题 margin-bottom 8、:489-495 图 margin-bottom 12、:499-501 .emptyAction margin-top 16）。
    Column({ space: 0 }) {
      Image($r('app.media.dsh_schedule_empty')).width(110).height(110).supportSvg2(true).accessibilityLevel('no')
        .margin({ bottom: 12 })
      Text(this.emptyTitle()).fontSize(14).textAlign(TextAlign.Center).fontColor($r('sys.color.font_tertiary'))
        .margin({ bottom: 8 })
      Button($r('app.string.desktop_schedule_creation_empty_action'), {
        type: ButtonType.Normal, buttonStyle: ButtonStyleMode.NORMAL
      }).key('desktopScheduleEmptyCreate').height(36).borderRadius(12).fontSize(14).margin({ top: 16 })
        .enabled(!this.busy && !this.draftBusy).onClick((): void => { this.chooseEditor(); })
    }.width('100%').padding({ left: 20, right: 20, top: 48, bottom: 48 })
      .alignItems(HorizontalAlign.Center)
  }

  @Builder
  private List() {
    // E2 D-M9：列间距归 0，筛选行下 14、搜索行下 16（TaskManagerPage.module.css:148-154 .filters margin-bottom:14、
    // :196-202 .searchTools margin-bottom:16），不再用容器 2 顶替；行距 2 由 .listRows 自己承担（见内层 Column）。
    Column({ space: 0 }) {
      // WebUI 的 TaskManagerPage.module.css：.filterTab 高 28、左右内边距 10、圆角 radius-sm(8)、
      // 14/22 字号，选中项用 interactive-bg-hover 底色；.filterTabs 的 chip 间距 12，整组左对齐。
      Row({ space: 12 }) {
        ForEach(['active', 'paused', 'ended', 'all'], (item: string): void => {
          Button(this.statusLabel(item), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .key('desktopScheduleFilter-' + item).height(28).padding({ left: 10, right: 10 }).borderRadius(8)
            .fontSize(14).fontColor(this.filter === item ? $r('sys.color.font_primary') : $r('sys.color.font_tertiary'))
            .backgroundColor(this.filter === item ? $r('sys.color.comp_background_tertiary') : Color.Transparent)
            .accessibilitySelected(this.filter === item).onClick((): void => {
              this.takePendingLocation();
              this.filter = item;
              this.refilter();
            })
        }, (item: string): string => item)
      // E2 D-M9：筛选行下留 14（TaskManagerPage.module.css:148-154 .filters margin-bottom:14）。
      }.width('100%').justifyContent(FlexAlign.Start).margin({ bottom: 14 })
      Row({ space: 8 }) {
        // WebUI 的 .searchField：高 36、radius-md(12)、0.5 的 border-l3 描边。
        Search({ value: this.search, placeholder: $r('app.string.desktop_schedule_search') })
          .key('desktopScheduleSearch').layoutWeight(1).height(36).borderRadius(12)
          .border({ width: 0.5, color: $r('app.color.workspace_border') })
          .onChange((text: string): void => { this.changeSearch(text); })
        if (this.filter !== 'active' && this.endedCount() > 0) {
          Button({ buttonStyle: ButtonStyleMode.TEXTUAL }) {
            Image($r('app.media.dsh_session_ellipsis')).width(16).height(16).supportSvg2(true).accessibilityLevel('no')
          }.key('desktopScheduleCatalogMore').width(35).height(35).padding(0)
            .accessibilityText($r('app.string.desktop_schedule_catalog_options')).enabled(!this.busy)
            .bindMenu(this.catalogActions(), desktopMenuOptions(Placement.BottomRight))
        }
      // E2 D-M9：搜索行下留 16（TaskManagerPage.module.css:196-202 .searchTools margin-bottom:16）。
      }.width('100%').margin({ bottom: 16 })
      if (this.catalogLoading) { LoadingProgress().width(18).height(18) }
      if (this.catalogError) {
        Row({ space: 7 }) {
          Text(this.catalogError).fontSize(12).key('desktopScheduleCatalogError').layoutWeight(1)
          Button($r('app.string.desktop_schedule_retry'), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .key('desktopScheduleCatalogRetry').onClick((): void => { this.refresh(); })
        }.width('100%')
      }
      Scroll() {
        // E2 D-M10：任务行行距 2（TaskManagerPage.module.css:298-305 .listRows gap:2）。
        Column({ space: 2 }) {
          ForEach(this.rows, (row: Object): void => {
            this.Task(row)
          }, (row: Object): string => (getString(row, 'id') ?? '') + ':' + (getString(row, 'updatedAt') ?? '') +
            ':' + (getString(row, 'status') ?? '') + ':' + desktopScheduleNextTime(row))
          if (this.searchPending) {
            LoadingProgress().width(18).height(18).key('desktopScheduleSearchPending')
          } else if (this.searchFailed) {
            Row({ space: 7 }) {
              Text($r('app.string.desktop_schedule_search_failed')).fontSize(12).layoutWeight(1)
              Button($r('app.string.desktop_schedule_retry'), { buttonStyle: ButtonStyleMode.TEXTUAL })
                .key('desktopScheduleSearchRetry').onClick((): void => { this.refilter(); })
            }.width('100%')
          } else if (this.catalogReady && this.rows.length === 0) {
            this.EmptyCatalog()
          }
          if (desktopScheduleShowsRecommendations(this.catalogReady, this.rows.length, this.search, this.filter)) {
            DesktopScheduleRecommendations({
              twoColumns: (this.splitPane() ? this.paneWidth * 0.53 : this.paneWidth) > 600,
              disabled: this.busy || this.draftBusy,
              onChoose: (prompt: Resource): void => { this.openDraft(prompt); }
            })
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).align(Alignment.TopStart).key('desktopScheduleCatalog')
    // WebUI 的列表吃详情之外的 53%（详情 flex 0 0 47%，CSS:505）。
    }.width(this.splitPane() ? '53%' : '100%').height('100%')
      .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private DetailTab(tabKey: string, label: Resource, selected: boolean, onChoose: () => void) {
    // E2 D-H6：13/16、500、下留 13 + 2 高下划线（TaskManagerPage.module.css:682-712 .detailTab/::after）。
    Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
      Column() {
        Text(label).fontSize(13).lineHeight(16).fontWeight(500)
          .fontColor(selected ? $r('sys.color.brand') : $r('sys.color.font_tertiary'))
          .padding({ bottom: 13 })
        Divider().strokeWidth(2).width('100%').color(selected ? $r('sys.color.brand') : Color.Transparent)
      }.height(44).justifyContent(FlexAlign.End)
    }.key(tabKey).height(44).padding(0).borderRadius(0).accessibilitySelected(selected).onClick(onChoose)
  }

  @Builder
  private Detail() {
    // E2 D-H6：tab 条 44 高、0 24 内距、0.5 底线（TaskManagerPage.module.css:628-638 .detailTabsBar）。
    Column({ space: 0 }) {
      Row({ space: 20 }) {
        // WebUI 的 tab 组内部间距 36、底对齐（CSS:642-656）。
        Row({ space: 36 }) {
          if (this.detailId()) {
            this.DetailTab('desktopScheduleRuleTab', $r('app.string.desktop_schedule_rules'), this.historyId.length === 0, (): void => {
              if (!this.busy) { this.historyId = ''; }
            })
            this.DetailTab('desktopScheduleHistoryTab', $r('app.string.desktop_schedule_records'), this.historyId.length > 0, (): void => {
              const row = this.taskById(this.detailId());
              if (row !== undefined && !this.busy) { this.taskAction('history', row); }
            })
          }
        }.alignItems(VerticalAlign.Bottom)
        Blank()
        this.DetailActions(this.detailRow())
      }.width('100%').height(44).padding({ left: 24, right: 24 })
        .borderWidth({ bottom: 0.5 }).borderColor($r('app.color.workspace_border'))
      Scroll() {
        Column({ space: 8 }) {
          if (this.historyId) { this.History() }
          else {
            if (this.editId.length > 0) { this.DetailHead() }
            this.Editor()
          }
        // E2 D-H4：详情滚动区 24/24/24/28 内距（TaskManagerPage.module.css:718-727 .detailScroll，--detail-gutter 24 见 :506）。
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 24, right: 24, top: 24, bottom: 28 })
      }.width('100%').layoutWeight(1).align(Alignment.TopStart)
      // E2 D-M12：编辑器（规则 tab）把保存区留成滚动区之外的底栏（TaskManagerPage.module.css:1294-1310，
      // TaskDetail.tsx:413 的 footer 就在滚动视图之后）。
      if (this.historyId.length === 0) { this.SaveFooter() }
    }.layoutWeight(1).height('100%').key('desktopScheduleDetail')
  }

  @Builder
  private CreateButtons() {
    Row() {
      Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.EMPHASIZED }) {
        Row({ space: 6 }) {
          Image($r('app.media.dsh_reference_menu_plus')).width(13).height(13).supportSvg2(true)
            .fillColor(Color.White).accessibilityLevel('no')
          Text($r('app.string.desktop_schedule_creation_new')).fontSize(13).fontColor(Color.White)
        }
      }.key('desktopScheduleNew').height(32).padding({ left: 12, right: 12 })
        .borderRadius({ topLeft: 12, bottomLeft: 12, topRight: 0, bottomRight: 0 })
        .enabled(!this.busy && !this.draftBusy)
        .onClick((): void => { this.openDraft($r('app.string.desktop_schedule_creation_create_prompt')); })
      Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.EMPHASIZED }) {
        Image($r('app.media.dsh_queue_chevron_down_outline')).width(12).height(12).supportSvg2(true)
          .fillColor(Color.White).accessibilityLevel('no')
      }.key('desktopScheduleCreateOptions').height(32).width(30).padding(0)
        .borderRadius({ topLeft: 0, bottomLeft: 0, topRight: 12, bottomRight: 12 })
        .borderWidth({ left: 1 }).borderColor('#40FFFFFF')
        .accessibilityText($r('app.string.desktop_schedule_creation_create_method'))
        .enabled(!this.busy && !this.draftBusy)
        .bindMenu(this.creationActions(), desktopMenuOptions(Placement.BottomRight))
    }
  }

  // WebUI 的 .pageContent 用 clamp(24px, 4vw, 48px) 做左右内边距、max-width 为 960 加两侧内边距；
  // 本机窗口宽度下 4vw 已超过上限，所以宽窗口取 48、窄窗口取 24。
  private pageInset(): number {
    return this.paneWidth >= 640 ? 48 : 24;
  }

  build() {
    // TaskManagerPage.module.css：.pageContent 底 48、标题行 padding-top 28 且 margin-bottom 24、
    // .listRows 行距 2（.pageHeading:57-67、:40-48、:298-305）。
    Column({ space: 24 }) {
      Row({ space: 16 }) {
        Text($r('app.string.desktop_experiment_schedule')).fontSize(20).lineHeight(28).fontWeight(FontWeight.Medium).layoutWeight(1)
        this.CreateButtons()
        Button($r('app.string.desktop_schedule_web'), { buttonStyle: ButtonStyleMode.TEXTUAL })
          .key('desktopScheduleOpenWeb').enabled(!this.busy).onClick((): void => { this.openWebLocation(); })
      }.width('100%')
      if (this.busy) { LoadingProgress().width(20).height(20) }
      if (this.status !== '') {
        Text(this.status).key('desktopScheduleStatus').fontSize(13).fontColor($r('sys.color.font_secondary')).width('100%')
      }
      Row({ space: 14 }) {
        // WebUI 到 760 才收起列表、只留详情（CSS:1408-1416），此前是 840。
        if (!this.splitPane()) { this.List() }
        if (this.hasDetail()) { this.Detail() }
      }.width('100%').layoutWeight(1).alignItems(VerticalAlign.Top)
    }.padding({ left: this.pageInset(), right: this.pageInset(), top: 28, bottom: 48 })
      .height('100%').layoutWeight(1).alignItems(HorizontalAlign.Start)
      .onAreaChange((_old: Area, area: Area): void => {
        const width = Number(area.width);
        if (Number.isFinite(width) && Math.abs(width - this.paneWidth) >= 1) { this.paneWidth = width; }
      })
  }
}
