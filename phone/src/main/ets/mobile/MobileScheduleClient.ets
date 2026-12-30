import { SessionHub } from 'appstate';
import { getString, getNumber, getRecord, getBoolean, getArray, isRecord } from 'connection';
import { argsFor, SCHEDULE_CATALOG, SCHEDULE_CREATE, SCHEDULE_EDIT, SCHEDULE_HISTORY } from 'dshcompat';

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
}

export interface MobileDelivery {
  scheduledAt: string;
  deliveredAt: string;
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
  return {
    id: id, title: title, prompt: prompt, status: status, kind: kind, updatedAt: updatedAt,
    scheduledAt: scheduledAt, running: getBoolean(value, 'executionActive') === true,
    once: once, everyMinutes: everyMinutes, count: rule.count, frequency: rule.frequency,
    interval: rule.interval, simple: rule.simple, lastDeliveredAt: lastDeliveredAt
  };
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
      const revised = taskForSession(result, this.session);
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
      const revised = taskForSession(result, this.session);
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
