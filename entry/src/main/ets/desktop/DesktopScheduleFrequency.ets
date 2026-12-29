import { getArray, getNumber, getString } from 'connection';

type ScheduleText = (key: Resource, ...args: string[]) => string;
type ScheduleUnit = (unit: string, count: number) => string;
const ISO_DAYS: string[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const DAY_LABELS: Resource[] = [
  $r('app.string.desktop_schedule_day_1'), $r('app.string.desktop_schedule_day_2'),
  $r('app.string.desktop_schedule_day_3'), $r('app.string.desktop_schedule_day_4'),
  $r('app.string.desktop_schedule_day_5'), $r('app.string.desktop_schedule_day_6'),
  $r('app.string.desktop_schedule_day_7')
];

function twoDigits(value: number): string { return String(value).padStart(2, '0'); }

function clock(hour: number, minute: number, second: number): string {
  return twoDigits(hour) + ':' + twoDigits(minute) + (second > 0 ? ':' + twoDigits(second) : '');
}

// Host 五字段 Cron，仅解读已存规则的显示值，不计算执行时间。星期日 7 与 0 等价。
function cronValues(field: string, min: number, max: number): number[] {
  const values = new Set<number>();
  for (const part of field.split(',')) {
    const groups = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part);
    if (!groups) { return []; }
    const star = groups[1] === '*';
    if ((star && groups[2]) || (!star && !groups[2] && groups[3])) { return []; }
    const first = star ? min : Number(groups[1]);
    const last = star ? max : Number(groups[2] ?? groups[1]);
    const step = Number(groups[3] ?? '1');
    if (first < min || last > max || first > last || !Number.isSafeInteger(step) || step < 1) { return []; }
    for (let i = first; i <= last; i += step) {
      values.add(max === 7 && i === 7 ? 0 : i);
    }
  }
  return Array.from(values).sort((left: number, right: number): number => left - right);
}

function cronStep(values: number[], count: number): number {
  if (values.length < 2 || values[0] !== 0) { return 0; }
  const step = values[1];
  return values[values.length - 1] + step >= count &&
    values.every((value: number, index: number): boolean => value === index * step) ? step : 0;
}

/** 对照随包 schedule-format.ts、task-record.ts 和 task-cron.ts。按列表共享 ICU 格式器。 */
export class DesktopScheduleFrequency {
  private readonly text: ScheduleText;
  private readonly unit: ScheduleUnit;
  private locale: string = '';
  private systemZone: string = '';
  private sampledAt: number = 0;
  private stamp?: Intl.DateTimeFormat;
  private month?: Intl.DateTimeFormat;
  private zones: Map<string, string> = new Map<string, string>();

  constructor(text: ScheduleText, unit: ScheduleUnit) {
    this.text = text;
    this.unit = unit;
  }

  setContext(locale: string, now: number): boolean {
    const system = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    // 规则时区可能独立切换夏令时。小时变化时使已缓存的偏移失效。
    if (this.locale === locale && this.systemZone === system &&
      Math.floor(now / 3600000) === Math.floor(this.sampledAt / 3600000)) { return false; }
    this.sampledAt = now;
    this.locale = locale;
    this.systemZone = system;
    this.zones.clear();
    this.month = undefined;
    this.stamp = undefined;
    return true;
  }

  // 即使规则指定其他时区，下次执行时间仍按本机时区显示，中文省年，英文保留年份。
  absolute(target: number): string {
    if (this.stamp === undefined) {
      this.stamp = new Intl.DateTimeFormat(this.locale, this.locale.startsWith('zh') ?
        { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } :
        { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    }
    return this.stamp.format(new Date(target));
  }

  private zoneLabel(zone: string): string {
    const cached = this.zones.get(zone);
    if (cached !== undefined) { return cached; }
    let result = zone;
    try {
      const at = new Date(this.sampledAt);
      const offsetParts = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
      const nameParts = new Intl.DateTimeFormat(this.locale, { timeZone: zone, timeZoneName: 'longGeneric' });
      const offset = offsetParts.formatToParts(at).find((p: Intl.DateTimeFormatPart): boolean =>
        p.type === 'timeZoneName')?.value ?? '';
      const name = nameParts.formatToParts(at).find((p: Intl.DateTimeFormatPart): boolean =>
        p.type === 'timeZoneName')?.value ?? '';
      if (/^GMT([+-]\d{2}:\d{2})?$/.test(offset)) {
        result = (offset === 'GMT' ? 'UTC+00:00' : offset.replace('GMT', 'UTC')) +
          (name && !/^GMT([+-]|$)/.test(name) ? ' · ' + name : '');
      }
    } catch (_) {
      // ICU 无此别名或未提供长名称时保留原始 IANA 标识。
    }
    this.zones.set(zone, result);
    return result;
  }

  private zoned(rule: string, zone: string): string {
    return !zone || zone === this.systemZone ? rule :
      this.text($r('app.string.desktop_schedule_zone_rule'), rule, this.zoneLabel(zone));
  }

  private custom(): string { return this.text($r('app.string.desktop_schedule_rule_custom')); }

  private interval(count: number, unit: string): string {
    return this.text($r('app.string.desktop_schedule_every'), String(count), this.unit(unit, count));
  }

  private calendar(time: string, days: number[], interval: number): string {
    if (days.length === 0) {
      return interval === 1 ? this.text($r('app.string.desktop_schedule_daily'), time) :
        this.text($r('app.string.desktop_schedule_daily_interval'), String(interval), time);
    }
    const weekdays = days.map((day: number): string => this.text(DAY_LABELS[day - 1]))
      .join(this.text($r('app.string.desktop_schedule_join')));
    return interval === 1 ? this.text($r('app.string.desktop_schedule_weekly'), weekdays, time) :
      this.text($r('app.string.desktop_schedule_weekly_interval'), String(interval), weekdays, time);
  }

  format(row: Object): string {
    const kind = getString(row, 'kind');
    if (kind === 'at' || kind === 'after') { return this.text($r('app.string.desktop_schedule_rule_once')); }
    if (kind === 'rrule') { return this.recurrence(getString(row, 'rrule') ?? ''); }
    if (kind === 'every') {
      const seconds = getNumber(row, 'everySeconds') ?? 0;
      if (!Number.isSafeInteger(seconds) || seconds <= 0) { return this.custom(); }
      if (seconds % 86400 === 0) { return this.interval(seconds / 86400, 'day'); }
      if (seconds % 3600 === 0) { return this.interval(seconds / 3600, 'hour'); }
      if (seconds % 60 === 0) { return this.interval(seconds / 60, 'minute'); }
      return this.interval(seconds, 'second');
    }
    const zone = getString(row, 'timeZone') ?? '';
    if (kind === 'cron') { return this.zoned(this.cron(getString(row, 'expression') ?? ''), zone); }
    if (kind !== 'daily' && kind !== 'weekly') { return this.custom(); }
    const parts = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?$/.exec(getString(row, 'time') ?? '');
    if (!parts) { return this.custom(); }
    const days: number[] = [];
    if (kind === 'weekly') {
      for (const day of getArray(row, 'weekdays') ?? []) {
        if (typeof day !== 'number' || !Number.isInteger(day) || day < 1 || day > 7) { return this.custom(); }
        days.push(day);
      }
      if (!days.length) { return this.custom(); }
    }
    return this.zoned(this.calendar(clock(Number(parts[1]), Number(parts[2]), Number(parts[3] ?? '0')), days, 1), zone);
  }

  // 与 hostFrequencyKind 同一可逆子集，额外限制字段、截止条件等保持「自定义」。
  private recurrence(rule: string): string {
    const start = /^DTSTART(?:;TZID=([^:\r\n]+))?:\d{8}T([01]\d|2[0-3])([0-5]\d)([0-5]\d)Z?$/m.exec(rule);
    const line = /^RRULE:(.+)$/m.exec(rule);
    if (!start || !line) { return this.custom(); }
    const fields = new Map<string, string>();
    const keys: string[] = [];
    for (const field of line[1].split(';')) {
      const parts = field.split('=');
      if (parts.length !== 2 || !parts[1] || fields.has(parts[0])) { return this.custom(); }
      fields.set(parts[0], parts[1]);
      keys.push(parts[0]);
    }
    const kind = fields.get('FREQ');
    const interval = Number(fields.get('INTERVAL') ?? '1');
    if (!Number.isSafeInteger(interval) || interval < 1) { return this.custom(); }
    if (kind === 'DAILY' && fields.get('COUNT') === '1' && fields.size === 2) {
      return this.text($r('app.string.desktop_schedule_rule_once'));
    }
    const accepts = (allowed: string[]): boolean => keys.every((key: string): boolean =>
      key === 'FREQ' || key === 'INTERVAL' || allowed.includes(key));
    if (accepts([]) && (kind === 'MINUTELY' || kind === 'HOURLY')) {
      return this.interval(interval, kind === 'MINUTELY' ? 'minute' : 'hour');
    }
    const zone = start[1] ?? 'UTC';
    const time = clock(Number(start[2]), Number(start[3]), Number(start[4]));
    if (kind === 'DAILY' && start[4] === '00' && accepts(['BYHOUR', 'BYMINUTE', 'BYSETPOS'])) {
      if (accepts([])) { return this.zoned(this.calendar(time, [], interval), zone); }
      const hour = fields.get('BYHOUR') ?? '';
      const minute = fields.get('BYMINUTE') ?? '';
      if (!/^([01]?\d|2[0-3])$/.test(hour) || !/^[0-5]?\d$/.test(minute) ||
        (fields.get('BYSETPOS') ?? '1') !== '1') { return this.custom(); }
      return this.zoned(this.calendar(clock(Number(hour), Number(minute), 0), [], interval), zone);
    }
    if (kind === 'WEEKLY' && accepts(['BYDAY'])) {
      const days = (fields.get('BYDAY') ?? '').split(',').map((day: string): number => ISO_DAYS.indexOf(day) + 1);
      return days.includes(0) ? this.custom() : this.zoned(this.calendar(time, days, interval), zone);
    }
    const day = /^([1-9]|[12]\d|3[01]),-1$/.exec(fields.get('BYMONTHDAY') ?? '');
    if (kind === 'MONTHLY' && accepts(['BYMONTHDAY', 'BYSETPOS']) && day && fields.get('BYSETPOS') === '1') {
      return this.zoned(interval === 1 ? this.text($r('app.string.desktop_schedule_monthly'), day[1], time) :
        this.text($r('app.string.desktop_schedule_monthly_interval'), String(interval), day[1], time), zone);
    }
    return this.custom();
  }

  private cronWeekdays(values: number[], join: string): string {
    const days = values.map((day: number): number => day === 0 ? 7 : day)
      .sort((left: number, right: number): number => left - right);
    const name = (day: number): string =>
      this.text($r('app.string.desktop_schedule_cron_weekday'), this.text(DAY_LABELS[day - 1]));
    const labels: string[] = [];
    for (let i = 0; i < days.length; i++) {
      let last = i;
      while (last + 1 < days.length && days[last + 1] === days[last] + 1) { last++; }
      if (last - i >= 2) {
        labels.push(this.text($r('app.string.desktop_schedule_cron_range'), name(days[i]), name(days[last])));
        i = last;
      } else { labels.push(name(days[i])); }
    }
    return labels.join(join);
  }

  private cronDays(fields: string[], days: number[], months: number[], weekdays: number[], join: string): string {
    let suffix = '';
    if (months.length < 12) {
      if (this.month === undefined) { this.month = new Intl.DateTimeFormat(this.locale, { month: 'long', timeZone: 'UTC' }); }
      const formatter = this.month;
      const names = months.map((m: number): string => formatter.format(new Date(Date.UTC(2026, m - 1, 1))));
      suffix = this.text($r('app.string.desktop_schedule_cron_months'), names.join(join));
    }
    // 至少一方以 * 起始则日和星期同时匹配，否则取并集。
    const both = fields[2].startsWith('*') || fields[4].startsWith('*');
    if (both ? days.length === 31 && weekdays.length === 7 : days.length === 31 || weekdays.length === 7) {
      return suffix ? this.text($r('app.string.desktop_schedule_cron_daily')) + suffix : '';
    }
    if (weekdays.length === 7) {
      return this.text($r('app.string.desktop_schedule_cron_month_days'), days.join(join)) + suffix;
    }
    const names = this.cronWeekdays(weekdays, join);
    if (days.length === 31) { return names + suffix; }
    return this.text(both ? $r('app.string.desktop_schedule_cron_and') :
      $r('app.string.desktop_schedule_cron_or'), days.join(join), names) + suffix;
  }

  private cron(expression: string): string {
    const fields = expression.trim().split(/\s+/);
    if (fields.length !== 5) { return this.custom(); }
    const minutes = cronValues(fields[0], 0, 59);
    const hours = cronValues(fields[1], 0, 23);
    const days = cronValues(fields[2], 1, 31);
    const months = cronValues(fields[3], 1, 12);
    const weekdays = cronValues(fields[4], 0, 7);
    if (!minutes.length || !hours.length || !days.length || !months.length || !weekdays.length) {
      return this.custom();
    }
    const join = this.text($r('app.string.desktop_schedule_join'));
    const day = this.cronDays(fields, days, months, weekdays, join);
    const prefix = day ? day + ' ' : '';
    const daily = prefix || this.text($r('app.string.desktop_schedule_cron_daily')) + ' ';
    const everyMinute = fields[0].startsWith('*') && minutes.length === 60;
    const onHour = minutes.length === 1 && minutes[0] === 0;
    const step = cronStep(minutes, 60);
    if (fields[1].startsWith('*') && hours.length === 24) {
      if (everyMinute) {
        return prefix + this.text(day ? $r('app.string.desktop_schedule_cron_per_minute') :
          $r('app.string.desktop_schedule_cron_every_minute'));
      }
      if (step >= 2) {
        return prefix + this.text(day ? $r('app.string.desktop_schedule_cron_per_minutes') :
          $r('app.string.desktop_schedule_cron_every_minutes'), String(step));
      }
      if (onHour) {
        return prefix + this.text(day ? $r('app.string.desktop_schedule_cron_per_hour') :
          $r('app.string.desktop_schedule_cron_every_hour'));
      }
      return daily + this.text($r('app.string.desktop_schedule_cron_hourly_at'), minutes.join(join));
    }
    const range = hours.length > 1 && hours[hours.length - 1] - hours[0] === hours.length - 1 ?
      this.text($r('app.string.desktop_schedule_cron_hours_range'), twoDigits(hours[0]), twoDigits(hours[hours.length - 1])) :
      hours.map(twoDigits).join(join);
    if (everyMinute) { return daily + this.text($r('app.string.desktop_schedule_cron_hours_minute'), range); }
    if (step >= 2) {
      return daily + this.text($r('app.string.desktop_schedule_cron_hours_minutes'), range, String(step));
    }
    const hourStep = cronStep(hours, 24);
    if (onHour && hourStep >= 2) {
      return prefix + this.text(day ? $r('app.string.desktop_schedule_cron_per_hours') :
        $r('app.string.desktop_schedule_cron_every_hours'), String(hourStep));
    }
    if (hours.length * minutes.length > 6) {
      return daily + this.text($r('app.string.desktop_schedule_cron_hours_at'), range, minutes.join(join));
    }
    const times: string[] = [];
    for (const hour of hours) {
      for (const minute of minutes) { times.push(clock(hour, minute, 0)); }
    }
    return daily + this.text($r('app.string.desktop_schedule_cron_at'), times.join(join));
  }
}
