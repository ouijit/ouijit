import type { Days, Schedule } from './definition';

const MINUTE = 60_000;
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_WORDS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** `--every`: `5m`, `90m`, `2h`, `1d`, or words: `5 minutes`, `hour`. */
export function parseEvery(text: string): number {
  const match = /^\s*(\d+)?\s*(m|min|mins|minutes?|h|hrs?|hours?|d|days?)\s*$/i.exec(text);
  if (!match) throw new Error(`Not an interval: "${text}". Write it as 5m, 2h or 1d`);
  const count = match[1] ? Number(match[1]) : 1;
  const unit = match[2][0].toLowerCase();
  const minutes = count * (unit === 'm' ? 1 : unit === 'h' ? 60 : 1440);
  if (minutes < 1) throw new Error('An interval is at least a minute');
  return minutes;
}

/** `--at`: `8:00`, `weekdays 9:00`, `mon,thu 17:30`. */
export function parseAt(text: string): { at: string; days: Days } {
  const match = /^\s*(?:([a-z,]+)\s+)?(\d{1,2}):(\d{2})\s*$/i.exec(text);
  if (!match) throw new Error(`Not a time: "${text}". Write it as 8:00, weekdays 9:00 or mon,thu 17:30`);
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (hours > 23 || minutes > 59) throw new Error(`Not a time: "${text}"`);
  return { at: `${hours}:${String(minutes).padStart(2, '0')}`, days: parseDays(match[1]) };
}

function parseDays(text: string | undefined): Days {
  const lower = text?.toLowerCase();
  if (!lower || lower === 'daily' || lower === 'day' || lower === 'every') return 'daily';
  if (lower === 'weekdays' || lower === 'weekday') return 'weekdays';
  const days = lower.split(',').map((name) => DAY_NAMES.indexOf(name.slice(0, 3)));
  if (days.some((day) => day < 0)) throw new Error(`Not days of the week: "${text}"`);
  return [...new Set(days)].sort();
}

/** What follows "Every" in the app's trigger field: `5 minutes`, `day at 8:00`, `weekday at 9:00`, `monday at 9:00`. */
export function parseScheduleWords(text: string): Schedule {
  const trimmed = text.trim().replace(/^every\s+/i, '');
  const at = /^(.+?)\s+at\s+(\d{1,2}:\d{2})$/i.exec(trimmed);
  if (at) {
    const days = at[1].toLowerCase().replace(/s$/, '');
    return parseAt(`${days === 'day' ? 'daily' : days === 'weekday' ? 'weekdays' : days} ${at[2]}`);
  }
  return { every: parseEvery(trimmed) };
}

export function parseCron(expression: string): CronFields {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error(`A cron expression has five fields: "${expression}"`);
  const [minute, hour, day, month, weekday] = parts;
  return {
    minutes: field(minute, 0, 59),
    hours: field(hour, 0, 23),
    days: field(day, 1, 31),
    months: field(month, 1, 12),
    weekdays: new Set(
      [
        ...field(
          weekday.toLowerCase().replace(/[a-z]{3}/g, (n) => String(DAY_NAMES.indexOf(n))),
          0,
          7,
        ),
      ].map((d) => d % 7),
    ),
    anyDay: day === '*',
    anyWeekday: weekday === '*',
  };
}

interface CronFields {
  minutes: Set<number>;
  hours: Set<number>;
  days: Set<number>;
  months: Set<number>;
  weekdays: Set<number>;
  anyDay: boolean;
  anyWeekday: boolean;
}

function field(text: string, min: number, max: number): Set<number> {
  const values = new Set<number>();
  for (const part of text.split(',')) {
    const [range, stepText] = part.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    const [from, end] = range === '*' ? [min, max] : range.split('-').map(Number);
    const to = end ?? (stepText === undefined ? from : max);
    if (![from, to, step].every(Number.isInteger) || from < min || to > max || from > to || step < 1) {
      throw new Error(`Not a cron field: "${text}"`);
    }
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values;
}

function cronMatches(fields: CronFields, date: Date): boolean {
  if (!fields.minutes.has(date.getMinutes()) || !fields.hours.has(date.getHours())) return false;
  if (!fields.months.has(date.getMonth() + 1)) return false;
  const day = fields.days.has(date.getDate());
  const weekday = fields.weekdays.has(date.getDay());
  // cron's rule: with both restricted, either one matching is enough.
  if (!fields.anyDay && !fields.anyWeekday) return day || weekday;
  return day && weekday;
}

function onDay(days: Days, weekday: number): boolean {
  if (days === 'daily') return true;
  if (days === 'weekdays') return weekday >= 1 && weekday <= 5;
  return days.includes(weekday);
}

/**
 * The first time after `after` that the schedule runs, in this machine's time.
 * An interval keeps to the clock from midnight, so every 5 minutes runs at :00, :05 and on.
 */
export function nextRun(schedule: Schedule, after: Date): Date {
  if ('every' in schedule) {
    const midnight = new Date(after);
    midnight.setHours(0, 0, 0, 0);
    const step = schedule.every * MINUTE;
    const next = new Date(midnight.getTime() + (Math.floor((after.getTime() - midnight.getTime()) / step) + 1) * step);
    const tomorrow = new Date(midnight);
    tomorrow.setDate(tomorrow.getDate() + 1);
    return next < tomorrow ? next : tomorrow;
  }
  const candidate = new Date(after);
  candidate.setSeconds(0, 0);
  if ('at' in schedule) {
    const [hours, minutes] = schedule.at.split(':').map(Number);
    for (let i = 0; i < 8; i++) {
      const day = new Date(after);
      day.setDate(day.getDate() + i);
      day.setHours(hours, minutes, 0, 0);
      if (day > after && onDay(schedule.days, day.getDay())) return day;
    }
    throw new Error('A schedule with no days never runs');
  }
  const fields = parseCron(schedule.cron);
  for (let i = 0; i < 366 * 24 * 60; i++) {
    candidate.setTime(candidate.getTime() + MINUTE);
    if (cronMatches(fields, candidate)) return candidate;
  }
  throw new Error(`"${schedule.cron}" never runs`);
}

/** What follows "Every": `5 minutes`, `day at 8:00`, `weekday at 9:00`. */
export function scheduleWords(schedule: Schedule): string {
  if ('every' in schedule) {
    const { every } = schedule;
    if (every % 1440 === 0) return every === 1440 ? 'day' : `${every / 1440} days`;
    if (every % 60 === 0) return every === 60 ? 'hour' : `${every / 60} hours`;
    return every === 1 ? 'minute' : `${every} minutes`;
  }
  if ('at' in schedule) {
    const days = schedule.days;
    const which = days === 'daily' ? 'day' : days === 'weekdays' ? 'weekday' : days.map((d) => DAY_WORDS[d]).join(', ');
    return `${which} at ${schedule.at}`;
  }
  return `time cron matches ${schedule.cron}`;
}
