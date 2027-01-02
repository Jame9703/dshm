import { SessionHub } from 'appstate';
import { getString, getNumber, getRecord, getBoolean, getArray, isRecord } from 'connection';
import { argsFor, SCHEDULE_CATALOG, SCHEDULE_CREATE, SCHEDULE_EDIT, SCHEDULE_HISTORY, SCHEDULE_LIST, SCHEDULE_RUN, SCHEDULE_DELIVERY_LIMITS, SCHEDULE_DELETE_INACTIVE } from 'dshcompat';

export interface MobileSchedule {
  id: string;
  title: string;
  prompt: string;
  status: string;
  kind: string;
  scheduledAt: string;
  updatedAt: string;
  running: boolean;
  once: boolean;
  everyMinutes: number;
  count: number;
  frequency: string;
  interval: number;
  simple: boolean;
  lastDeliveredAt: string;
  timeZone: string;
  clock: string;
  weekdays: number[];
  cronExpression: string;
  rruleText: string;
  everySeconds: number;
  afterSeconds: number;
  targetKind: string;
  targetSessionId: string;
  deliverySessionId: string;
  deliveryAt: string;
  deliveryFloorEndsAt: string;
}

export interface MobileDelivery {
  scheduledAt: string;
  deliveredAt: string;
  targetSessionId?: string;
}

/** Editable timing selector shared by create and edit. `keep` leaves stored timing untouched. */
export interface MobileTimingDraft {
  kind: string;
  minutes?: number;
  date?: string;
  time?: string;
  timeZone?: string;
  weekdays?: number[];
  expression?: string;
  rrule?: string;
}

interface ScheduleRruleInfo {
  once: boolean;
  count: number;
  frequency: string;
  interval: number;
  simple: boolean;
}

const RRULE_FREQUENCIES: string[] = ['MINUTELY', 'HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];
const RRULE_SIMPLE_FIELDS: string[] = ['FREQ', 'INTERVAL', 'COUNT', 'UNTIL'];

function rrulePositiveInteger(raw: string): number {
  if (!/^[0-9]+$/.test(raw)) { return 0; }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function parseRrule(rrule: string): ScheduleRruleInfo {
  const info: ScheduleRruleInfo = { once: false, count: 0, frequency: '', interval: 1, simple: false };
  if (!rrule) { return info; }
  const rules = rrule.split('\n').map((line: string): string => line.trim())
    .filter((line: string): boolean => /^RRULE:/i.test(line));
  if (rules.length !== 1) { return info; }
  const seen = new Set<string>();
  let simple = true;
  for (const part of rules[0].slice(6).split(';')) {
    const pieces = part.split('=');
    const key = pieces[0].trim().toUpperCase();
    if (pieces.length !== 2 || seen.has(key)) { simple = false; continue; }
    seen.add(key);
    const raw = pieces[1].trim().toUpperCase();
    if (!RRULE_SIMPLE_FIELDS.includes(key) || !raw) { simple = false; continue; }
    if (key === 'FREQ' && RRULE_FREQUENCIES.includes(raw)) { info.frequency = raw; }
    if (key === 'COUNT') { info.count = rrulePositiveInteger(raw); }
    if (key === 'INTERVAL') {
      const interval = rrulePositiveInteger(raw);
      if (!interval) { simple = false; } else { info.interval = interval; }
    }
  }
  info.once = info.count === 1;
  info.simple = simple && !!info.frequency;
  return info;
}

interface ScheduleExtra {
  timeZone: string;
  clock: string;
  weekdays: number[];
  cronExpression: string;
  rruleText: string;
  everySeconds: number;
  afterSeconds: number;
  deliverySessionId: string;
  deliveryAt: string;
  deliveryFloorEndsAt: string;
}

/** Parse wall-clock fields and delivery metadata shared by session and management projections. */
function scheduleExtra(value: Record<string, Object>): ScheduleExtra {
  const time = getString(value, 'time') ?? '';
  const rawDays = getArray(value, 'weekdays');
  const weekdays: number[] = [];
  if (rawDays !== undefined) {
    for (const day of rawDays) {
      if (typeof day === 'number' && Number.isSafeInteger(day) && day >= 1 && day <= 7 && !weekdays.includes(day)) {
        weekdays.push(day);
      }
    }
  }
  const lastDelivery = getRecord(value, 'lastDelivery');
  const deliveryAt = getString(lastDelivery, 'deliveredAt') ?? '';
  return {
    timeZone: getString(value, 'timeZone') ?? '',
    clock: /^[0-2][0-9]:[0-5][0-9]/.test(time) ? time.slice(0, 5) : '',
    weekdays: weekdays,
    cronExpression: getString(value, 'expression') ?? '',
    rruleText: getString(value, 'rrule') ?? '',
    everySeconds: getNumber(value, 'everySeconds') ?? 0,
    afterSeconds: getNumber(value, 'afterSeconds') ?? 0,
    deliverySessionId: getString(lastDelivery, 'targetSessionId') ?? '',
    deliveryAt: Number.isFinite(Date.parse(deliveryAt)) ? deliveryAt : '',
    deliveryFloorEndsAt: getString(value, 'deliveryFloorEndsAt') ?? ''
  };
}

export function taskForSession(value: Object | undefined, session: string): MobileSchedule | undefined {
  if (!isRecord(value) || !session) { return undefined; }
  const target = getRecord(value, 'target');
  if (getString(target, 'kind') !== 'session' || getString(target, 'sessionId') !== session) { return undefined; }
  const id = getString(value, 'id') ?? '';
  const title = getString(value, 'title') ?? '';
  const prompt = getString(value, 'prompt') ?? '';
  const status = getString(value, 'status') ?? '';
  const kind = getString(value, 'kind') ?? '';
  const updatedAt = getString(value, 'updatedAt') ?? '';
  const scheduledAt = getString(value, 'scheduledAt') ?? '';
  if (!id || id.length > 512 || !title || !prompt || !Number.isFinite(Date.parse(scheduledAt)) ||
    (status !== 'active' && status !== 'paused' && status !== 'ended')) { return undefined; }
  const rrule = getString(value, 'rrule') ?? '';
  const rule = parseRrule(kind === 'rrule' ? rrule : '');
  const everySeconds = getNumber(value, 'everySeconds');
  const once = kind === 'after' || kind === 'at' || (kind === 'rrule' && rule.once);
  let everyMinutes = 0;
  if (kind === 'every' && everySeconds !== undefined && Number.isSafeInteger(everySeconds) && everySeconds > 0 && everySeconds % 60 === 0) {
    everyMinutes = everySeconds / 60;
  }
  let lastDeliveredAt = '';
  const lastDelivery = getRecord(value, 'lastDelivery');
  const deliverySession = getString(lastDelivery, 'targetSessionId');
  const deliveredAt = getString(lastDelivery, 'deliveredAt') ?? '';
  if (deliverySession === session && Number.isFinite(Date.parse(deliveredAt))) {
    lastDeliveredAt = deliveredAt;
  }
  const extra = scheduleExtra(value);
  return {
    id: id, title: title, prompt: prompt, status: status, kind: kind, updatedAt: updatedAt,
    scheduledAt: scheduledAt, running: getBoolean(value, 'executionActive') === true,
    once: once, everyMinutes: everyMinutes, count: rule.count, frequency: rule.frequency,
    interval: rule.interval, simple: rule.simple, lastDeliveredAt: lastDeliveredAt,
    timeZone: extra.timeZone, clock: extra.clock, weekdays: extra.weekdays,
    cronExpression: extra.cronExpression, rruleText: extra.rruleText,
    everySeconds: extra.everySeconds, afterSeconds: extra.afterSeconds,
    targetKind: 'session', targetSessionId: session,
    deliverySessionId: extra.deliverySessionId, deliveryAt: extra.deliveryAt,
    deliveryFloorEndsAt: extra.deliveryFloorEndsAt
  };
}

/** Host-wide task projection: accepts every stored target kind for the task manager. */
export function taskForManager(value: Object | undefined): MobileSchedule | undefined {
  if (!isRecord(value)) { return undefined; }
  const target = getRecord(value, 'target');
  const targetKind = getString(target, 'kind') ?? '';
  if (targetKind !== 'session' && targetKind !== 'new_once' && targetKind !== 'new') { return undefined; }
  const targetSessionId = getString(target, 'sessionId') ?? '';
  if (targetKind === 'session' && !targetSessionId) { return undefined; }
  const id = getString(value, 'id') ?? '';
  const title = getString(value, 'title') ?? '';
  const prompt = getString(value, 'prompt') ?? '';
  const status = getString(value, 'status') ?? '';
  const kind = getString(value, 'kind') ?? '';
  const updatedAt = getString(value, 'updatedAt') ?? '';
  const scheduledAt = getString(value, 'scheduledAt') ?? '';
  if (!id || id.length > 512 || !title || !prompt || !Number.isFinite(Date.parse(scheduledAt)) ||
    (status !== 'active' && status !== 'paused' && status !== 'ended')) { return undefined; }
  const rrule = getString(value, 'rrule') ?? '';
  const rule = parseRrule(kind === 'rrule' ? rrule : '');
  const everySeconds = getNumber(value, 'everySeconds');
  const once = kind === 'after' || kind === 'at' || (kind === 'rrule' && rule.once);
  let everyMinutes = 0;
  if (kind === 'every' && everySeconds !== undefined && Number.isSafeInteger(everySeconds) && everySeconds > 0 && everySeconds % 60 === 0) {
    everyMinutes = everySeconds / 60;
  }
  const extra = scheduleExtra(value);
  return {
    id: id, title: title, prompt: prompt, status: status, kind: kind, updatedAt: updatedAt,
    scheduledAt: scheduledAt, running: getBoolean(value, 'executionActive') === true,
    once: once, everyMinutes: everyMinutes, count: rule.count, frequency: rule.frequency,
    interval: rule.interval, simple: rule.simple,
    lastDeliveredAt: extra.deliverySessionId === targetSessionId ? extra.deliveryAt : '',
    timeZone: extra.timeZone, clock: extra.clock, weekdays: extra.weekdays,
    cronExpression: extra.cronExpression, rruleText: extra.rruleText,
    everySeconds: extra.everySeconds, afterSeconds: extra.afterSeconds,
    targetKind: targetKind, targetSessionId: targetSessionId,
    deliverySessionId: extra.deliverySessionId, deliveryAt: extra.deliveryAt,
    deliveryFloorEndsAt: extra.deliveryFloorEndsAt
  };
}

/** Build a typed timing selector from the guided editor draft; undefined rejects invalid input. */
export function timingFromDraft(draft: MobileTimingDraft): Record<string, Object> | undefined {
  const kind = draft.kind;
  const zone = (draft.timeZone ?? '').trim();
  const clock = (draft.time ?? '').trim();
  const clockOk = /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(clock);
  if (kind === 'after' || kind === 'every') {
    const minutes = draft.minutes === undefined ? 0 : draft.minutes;
    if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 525600) { return undefined; }
    if (kind === 'after') { return { 'kind': 'after', 'after_seconds': minutes * 60 }; }
    return { 'kind': 'every', 'every_seconds': minutes * 60 };
  }
  if (kind === 'at') {
    const date = (draft.date ?? '').trim();
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date) || !clockOk || !zone) { return undefined; }
    const at: Record<string, Object> = { 'date': date, 'time': clock + ':00', 'time_zone': zone };
    return { 'kind': 'at', 'at': at };
  }
  if (kind === 'daily') {
    if (!clockOk || !zone) { return undefined; }
    const daily: Record<string, Object> = { 'time': clock + ':00', 'time_zone': zone };
    return { 'kind': 'daily', 'daily': daily };
  }
  if (kind === 'weekly') {
    const raw = draft.weekdays ?? [];
    const days: number[] = [];
    for (const day of raw) {
      if (Number.isSafeInteger(day) && day >= 1 && day <= 7 && !days.includes(day)) { days.push(day); }
    }
    days.sort((a: number, b: number): number => a - b);
    if (!clockOk || !zone || days.length === 0) { return undefined; }
    const weekly: Record<string, Object> = { 'time': clock + ':00', 'time_zone': zone, 'weekdays': days };
    return { 'kind': 'weekly', 'weekly': weekly };
  }
  if (kind === 'cron') {
    const expression = (draft.expression ?? '').trim();
    if (!expression || !zone) { return undefined; }
    const cron: Record<string, Object> = { 'expression': expression, 'time_zone': zone };
    return { 'kind': 'cron', 'cron': cron };
  }
  if (kind === 'rrule') {
    const rrule = (draft.rrule ?? '').trim();
    if (!rrule.startsWith('DTSTART')) { return undefined; }
    return { 'kind': 'rrule', 'rrule': rrule };
  }
  return undefined;
}

// Decode only attributed host messages. Unknown formats keep their full original text.
export function scheduleNoticeId(body: string): string {
  const lines = body.split('\n');
  const change = lines[0] === '[SCHEDULE CHANGE]' && lines.length === 6 &&
    (lines[3] === 'change: created' || lines[3] === 'change: updated');
  const reminder = lines[0] === '[SCHEDULE REMINDER]' && lines.length === 5;
  if (!change && !reminder) { return ''; }
  const prefix = 'schedule_id_json: ';
  const field = lines[change ? 4 : 2];
  if (!field.startsWith(prefix) || scheduleNotice(body) === body) { return ''; }
  try {
    const id: Object = JSON.parse(field.slice(prefix.length));
    return typeof id === 'string' && id.length <= 512 && !/\s/.test(id) ? id : '';
  } catch (_err) { return ''; }
}

export function scheduleNotice(body: string): string {
  const lines = body.split('\n');
  try {
    if (lines[0] === '[SCHEDULE REMINDER BATCH]' && lines.length === 3 &&
      lines[2].startsWith('reminders_json: ')) {
      const items: Object = JSON.parse(lines[2].slice('reminders_json: '.length));
      if (!Array.isArray(items) || !items.length) { return body; }
      const prompts: string[] = [];
      for (let i = 0; i < items.length; i++) {
        const prompt = getString(items[i], 'reminder_prompt');
        if (!prompt) { return body; }
        prompts.push(prompt);
      }
      return prompts.join('\n\n');
    }
    const change = lines[0] === '[SCHEDULE CHANGE]' && lines.length === 6;
    const reminder = lines[0] === '[SCHEDULE REMINDER]' && lines.length === 5;
    if (!change && !reminder) { return body; }
    const key = change ? 'schedule_title_json: ' : 'reminder_prompt_json: ';
    const last = lines[lines.length - 1];
    if (!last.startsWith(key)) { return body; }
    const content: Object = JSON.parse(last.slice(key.length));
    if (typeof content === 'string' && content.length > 0) { return content; }
  } catch (_err) { /* Keep future wire formats visible. */ }
  return body;
}

/** One panel, one connection. Never repeat a write after an ambiguous response. */
export class MobileScheduleClient {
  createdId: string = '';
  createdTask: MobileSchedule | undefined = undefined;
  deliveryLimitSeconds: number = -1;
  private readonly hub: SessionHub = SessionHub.shared();
  private readonly conn = this.hub.terminalConnection();
  private readonly session: string;
  private readonly host: number;
  private readonly valid: () => boolean;
  private known: Map<string, MobileSchedule> = new Map<string, MobileSchedule>();
  private revision: number = 0;
  private writing: boolean = false;

  constructor(session: string, host: number, valid: () => boolean) {
    this.session = session;
    this.host = host;
    this.valid = valid;
  }

  private current(): boolean {
    if (!this.session || !this.valid() || this.hub.terminalHostRevision() !== this.host ||
      this.hub.terminalConnection() !== this.conn) { return false; }
    const snap = this.hub.snapshot();
    return snap.connected && snap.selectedSessionId === this.session && !snap.subagentParentId &&
      !snap.subagentReadOnly && !snap.archivedSessionIds.includes(this.session);
  }

  /** Keep session-scoped validation strict while allowing Host-wide manager tasks. */
  private adopt(value: Object | undefined, model: MobileSchedule): MobileSchedule | undefined {
    if (model.targetKind === 'session' && model.targetSessionId === this.session) {
      return taskForSession(value, this.session);
    }
    const parsed = taskForManager(value);
    if (!parsed || parsed.targetKind !== model.targetKind || parsed.targetSessionId !== model.targetSessionId) {
      return undefined;
    }
    return parsed;
  }

  private async call(method: string, body: Record<string, Object>): Promise<Object | undefined> {
    try {
      if (!this.current()) { return undefined; }
      const args = argsFor(method, body);
      if (args === undefined) { return undefined; }
      const result = await this.conn.call(method, args, { timeoutMs: 20000, allowAuthRetry: false });
      if (result.ok && this.current()) { return result.value; }
    } catch (_err) { /* No task contents in diagnostics. */ }
    return undefined;
  }

  watch(listener: () => void): () => void {
    return this.hub.watchScheduleChanges((): void => {
      if (this.current()) { listener(); }
    });
  }

  async list(): Promise<MobileSchedule[] | undefined> {
    if (this.writing || !this.current()) { return undefined; }
    const token = ++this.revision;
    this.known.clear();
    const value = await this.call(SCHEDULE_CATALOG, {});
    if (token !== this.revision || !Array.isArray(value)) { return undefined; }
    const scoped: MobileSchedule[] = [];
    for (let i = 0; i < value.length; i++) {
      const task = taskForSession(value[i], this.session);
      if (task && !this.known.has(task.id)) {
        this.known.set(task.id, task);
        scoped.push(task);
      }
    }
    return scoped;
  }

  async create(title: string, prompt: string, minutes: number, repeat: boolean = false): Promise<boolean> {
    if (this.writing || !this.current() || !title.trim() || !prompt.trim() ||
      !Number.isSafeInteger(minutes) || minutes < 1 || minutes > 525600) { return false; }
    let timing: Record<string, Object> = { 'kind': 'after', 'after_seconds': minutes * 60 };
    if (repeat) { timing = { 'kind': 'every', 'every_seconds': minutes * 60 }; }
    const target: Record<string, Object> = { 'kind': 'session', 'sessionId': this.session };
    this.writing = true;
    this.revision++;
    try {
      const result = await this.call(SCHEDULE_CREATE, {
        'title': title.trim(), 'prompt': prompt.trim(), 'timing': timing, 'target': target
      });
      const created = taskForSession(result, this.session);
      if (!created || created.title !== title.trim() || created.prompt !== prompt.trim() ||
        (repeat ? created.everyMinutes !== minutes : !created.once)) { return false; }
      this.createdId = created.id;
      return true;
    } finally { this.writing = false; }
  }

  async change(task: MobileSchedule, action: string): Promise<boolean> {
    if (this.writing || !this.current() || this.known.get(task.id) !== task ||
      !Number.isFinite(Date.parse(task.updatedAt)) || task.running) { return false; }
    const body: Record<string, Object> = { 'id': task.id, 'expectedUpdatedAt': task.updatedAt };
    if (action === 'delete') {
      body['action'] = 'delete';
    } else if ((action === 'pause' && task.status === 'active') ||
      (action === 'resume' && task.status === 'paused')) {
      const patch: Record<string, Object> = { 'active': action === 'resume' };
      body['action'] = 'update';
      body['patch'] = patch;
    } else { return false; }
    this.writing = true;
    this.revision++;
    try {
      const result = await this.call(SCHEDULE_EDIT, body);
      if (!result || getString(result, 'id') !== task.id) { return false; }
      if (action === 'delete') { return getBoolean(result, 'deleted') === true; }
      const revised = this.adopt(result, task);
      return revised !== undefined && revised.status === (action === 'pause' ? 'paused' : 'active');
    } finally {
      this.writing = false;
      this.known.delete(task.id);
    }
  }

  async edit(task: MobileSchedule, title: string, prompt: string, minutes: number, mode: string): Promise<boolean> {
    const nextTitle = title.trim();
    const nextPrompt = prompt.trim();
    if (this.writing || !this.current() || this.known.get(task.id) !== task ||
      !Number.isFinite(Date.parse(task.updatedAt)) || task.running || !nextTitle || !nextPrompt ||
      !Number.isSafeInteger(minutes) || minutes < 1 || minutes > 525600) { return false; }
    const patch: Record<string, Object> = { 'title': nextTitle, 'prompt': nextPrompt };
    if (mode === 'after') {
      const timing: Record<string, Object> = { 'kind': 'after', 'after_seconds': minutes * 60 };
      patch['timing'] = timing;
    } else if (mode === 'every') {
      const timing: Record<string, Object> = { 'kind': 'every', 'every_seconds': minutes * 60 };
      patch['timing'] = timing;
    } else if (mode !== 'keep') {
      return false;
    }
    const body: Record<string, Object> = {
      'id': task.id, 'action': 'update', 'patch': patch, 'expectedUpdatedAt': task.updatedAt
    };
    this.writing = true;
    this.revision++;
    try {
      const result = await this.call(SCHEDULE_EDIT, body);
      if (!result || getString(result, 'id') !== task.id) { return false; }
      const revised = this.adopt(result, task);
      if (!revised || revised.title !== nextTitle || revised.prompt !== nextPrompt ||
        (task.status === 'paused' && revised.status !== 'paused')) { return false; }
      if (mode === 'every') { return revised.everyMinutes === minutes; }
      if (mode === 'after') { return revised.once; }
      return revised.kind === task.kind;
    } finally {
      this.writing = false;
      this.known.delete(task.id);
    }
  }

  /** Host-wide task page: `all` / `active` / `inactive`, newest host order preserved. */
  async listAll(scope: string): Promise<MobileSchedule[] | undefined> {
    if (this.writing || !this.current()) { return undefined; }
    if (scope !== 'all' && scope !== 'active' && scope !== 'inactive') { return undefined; }
    const token = ++this.revision;
    this.known.clear();
    const body: Record<string, Object> = { 'limit': 200 };
    if (scope === 'active') { body['active'] = true; }
    if (scope === 'inactive') { body['active'] = false; }
    const value = await this.call(SCHEDULE_LIST, body);
    if (token !== this.revision || !isRecord(value)) { return undefined; }
    const items = getArray(value, 'items');
    if (items === undefined) { return undefined; }
    const rows: MobileSchedule[] = [];
    for (const row of items) {
      const task = taskForManager(row);
      if (task && !this.known.has(task.id)) {
        this.known.set(task.id, task);
        rows.push(task);
      }
    }
    return rows;
  }

  /** Create with a guided timing selector and an explicit Host-wide delivery target. */
  async createTimed(title: string, prompt: string, draft: MobileTimingDraft, targetKind: string = 'session'): Promise<boolean> {
    if (this.writing || !this.current() || !title.trim() || !prompt.trim() ||
      title.trim().length > 120) { return false; }
    if (targetKind !== 'session' && targetKind !== 'new_once' && targetKind !== 'new') { return false; }
    const timing = timingFromDraft(draft);
    if (timing === undefined) { return false; }
    const target: Record<string, Object> = targetKind === 'session'
      ? { 'kind': 'session', 'sessionId': this.session } : { 'kind': targetKind };
    this.writing = true;
    this.revision++;
    try {
      const result = await this.call(SCHEDULE_CREATE, {
        'title': title.trim(), 'prompt': prompt.trim(), 'timing': timing, 'target': target
      });
      const created = taskForManager(result);
      if (!created || created.title !== title.trim() || created.prompt !== prompt.trim() ||
        created.targetKind !== targetKind || created.kind !== draft.kind) { return false; }
      if (targetKind === 'session' && created.targetSessionId !== this.session) { return false; }
      this.createdId = created.id;
      this.createdTask = created;
      this.known.set(created.id, created);
      return true;
    } finally { this.writing = false; }
  }

  /** Edit text together with an optional guided timing change; `keep`/undefined never sends timing. */
  async editTimed(task: MobileSchedule, title: string, prompt: string, draft: MobileTimingDraft | undefined): Promise<boolean> {
    const nextTitle = title.trim();
    const nextPrompt = prompt.trim();
    if (this.writing || !this.current() || this.known.get(task.id) !== task ||
      !Number.isFinite(Date.parse(task.updatedAt)) || task.running || !nextTitle || !nextPrompt) { return false; }
    const patch: Record<string, Object> = { 'title': nextTitle, 'prompt': nextPrompt };
    let nextKind = '';
    if (draft !== undefined && draft.kind !== 'keep') {
      const timing = timingFromDraft(draft);
      if (timing === undefined) { return false; }
      patch['timing'] = timing;
      nextKind = draft.kind;
    }
    const body: Record<string, Object> = {
      'id': task.id, 'action': 'update', 'patch': patch, 'expectedUpdatedAt': task.updatedAt
    };
    this.writing = true;
    this.revision++;
    try {
      const result = await this.call(SCHEDULE_EDIT, body);
      if (!result || getString(result, 'id') !== task.id) { return false; }
      const revised = this.adopt(result, task);
      if (!revised || revised.title !== nextTitle || revised.prompt !== nextPrompt ||
        (task.status === 'paused' && revised.status !== 'paused')) { return false; }
      if (nextKind.length > 0) { return revised.kind === nextKind; }
      return revised.kind === task.kind;
    } finally {
      this.writing = false;
      this.known.delete(task.id);
    }
  }

  /** Manual run of a known task; distinguishes queued, pending-slot and failure. */
  async run(task: MobileSchedule): Promise<string | undefined> {
    if (this.writing || !this.current() || this.known.get(task.id) !== task || task.status === 'ended') {
      return undefined;
    }
    this.writing = true;
    this.revision++;
    try {
      const result = await this.call(SCHEDULE_RUN, { 'id': task.id });
      if (!isRecord(result) || getString(result, 'id') !== task.id) { return 'failed'; }
      const code = getString(result, 'code') ?? '';
      if (code === 'schedule_execution_pending') { return 'pending'; }
      if (code === 'schedule_not_found') { return 'missing'; }
      return this.adopt(result, task) !== undefined ? 'queued' : 'failed';
    } finally { this.writing = false; }
  }

  /** Read the Host's minimum interval between new-session deliveries. */
  async loadDeliveryLimits(): Promise<number | undefined> {
    if (this.writing || !this.current()) { return undefined; }
    const value = await this.call(SCHEDULE_DELIVERY_LIMITS, {});
    if (!isRecord(value)) { return undefined; }
    const interval = getNumber(value, 'newSessionIntervalSeconds');
    if (interval === undefined || !Number.isSafeInteger(interval) || interval < 0) { return undefined; }
    this.deliveryLimitSeconds = interval;
    return interval;
  }

  /** Remove every ended Host task; returns the removed count or undefined on failure. */
  async deleteInactive(): Promise<number | undefined> {
    if (this.writing || !this.current()) { return undefined; }
    this.writing = true;
    this.revision++;
    try {
      const result = await this.call(SCHEDULE_DELETE_INACTIVE, {});
      if (!isRecord(result)) { return undefined; }
      const count = getNumber(result, 'deleted');
      if (count === undefined || !Number.isSafeInteger(count) || count < 0) { return undefined; }
      this.known.clear();
      return count;
    } finally { this.writing = false; }
  }

  /** Task-manager delivery history: keeps every target session for cross-session jumping. */
  async historyAll(task: MobileSchedule): Promise<MobileDelivery[] | undefined> {
    if (this.writing || !this.current() || this.known.get(task.id) !== task) { return undefined; }
    const token = this.revision;
    const value = await this.call(SCHEDULE_HISTORY, { 'id': task.id, 'limit': 20 });
    if (token !== this.revision || !value || getString(value, 'id') !== task.id) { return undefined; }
    const records = getArray(value, 'records');
    if (records === undefined) { return undefined; }
    const output: MobileDelivery[] = [];
    for (const row of records) {
      const targetSessionId = getString(row, 'targetSessionId') ?? '';
      const scheduledAt = getString(row, 'scheduledAt') ?? '';
      const deliveredAt = getString(row, 'deliveredAt') ?? '';
      if (!targetSessionId || !Number.isFinite(Date.parse(scheduledAt)) ||
        !Number.isFinite(Date.parse(deliveredAt))) { continue; }
      output.push({ scheduledAt: scheduledAt, deliveredAt: deliveredAt, targetSessionId: targetSessionId });
    }
    return output;
  }

  async history(task: MobileSchedule): Promise<MobileDelivery[] | undefined> {
    if (this.writing || !this.current() || this.known.get(task.id) !== task) { return undefined; }
    const token = this.revision;
    const value = await this.call(SCHEDULE_HISTORY, { 'id': task.id, 'limit': 20 });
    if (token !== this.revision || !value || getString(value, 'id') !== task.id) { return undefined; }
    const records = getArray(value, 'records');
    if (records === undefined) { return undefined; }
    const output: MobileDelivery[] = [];
    for (const row of records) {
      if (getString(row, 'targetSessionId') !== this.session) { continue; }
      const scheduledAt = getString(row, 'scheduledAt') ?? '';
      const deliveredAt = getString(row, 'deliveredAt') ?? '';
      if (!Number.isFinite(Date.parse(scheduledAt)) || !Number.isFinite(Date.parse(deliveredAt))) { continue; }
      output.push({ scheduledAt: scheduledAt, deliveredAt: deliveredAt });
    }
    return output;
  }
}
