export const repeatOptions = ['once', 'daily', 'weekly'] as const;
export type Repeat = typeof repeatOptions[number];

export interface ScheduleTiming {
  due: number;
  repeat: Repeat;
  timezone: string;
  anchor: number | null;
}

export interface Reminder extends Omit<ScheduleTiming, 'anchor'> {
  id: string;
  revision: string;
  title: string;
  paused: boolean;
  lastDelivered: number | null;
  desktopNotified: number | null;
}

export interface ScheduleRun {
  id: string;
  due: number;
  started: number | null;
  finished: number | null;
  manual: boolean;
  status: 'running' | 'done' | 'failed';
  error: string | null;
  message: string | null;
  session: string | null;
}

const day = 86_400_000;
const calendar = (timeZone: string) => new Intl.DateTimeFormat('en-CA', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23',
});

function wallTime(epoch: number, formatter: Intl.DateTimeFormat) {
  const fields = new Map(formatter.formatToParts(epoch).map(item => [item.type, Number(item.value)]));
  return Date.UTC(fields.get('year')!, fields.get('month')! - 1, fields.get('day')!, fields.get('hour')!,
    fields.get('minute')!, fields.get('second')!, epoch % 1000);
}

export function localScheduleValue(epoch: number, timezone: string) {
  return new Date(wallTime(epoch, calendar(timezone))).toISOString().slice(0, 16);
}

function instantAt(wall: number, formatter: Intl.DateTimeFormat) {
  const offsets = new Set<number>();
  for (const sample of [wall - 2 * day, wall, wall + 2 * day]) offsets.add(wallTime(sample, formatter) - sample);
  const candidates = [...offsets].map(offset => wall - offset).sort((a, b) => a - b);
  // Choose the earlier occurrence in a repeated hour. Move forward by the
  // transition gap when the requested clock time does not exist.
  const exact = candidates.find(candidate => wallTime(candidate, formatter) === wall);
  return exact ?? candidates.find(candidate => wallTime(candidate, formatter) > wall) ?? candidates[0];
}

export function scheduleStart(value: string | number, timezone: string) {
  const formatter = calendar(timezone);
  if (typeof value === 'number') return { due: value, anchor: wallTime(value, formatter) };
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new RangeError('Invalid local time');
  const anchor = Date.parse(value + 'Z');
  if (!Number.isFinite(anchor) || new Date(anchor).toISOString().slice(0, 16) !== value) throw new RangeError('Invalid local time');
  return { due: instantAt(anchor, formatter), anchor };
}

export function nextOccurrence(timing: ScheduleTiming, after: number) {
  if (timing.repeat === 'once' || timing.anchor === null) return timing.due;
  const formatter = calendar(timing.timezone);
  const interval = timing.repeat === 'daily' ? day : 7 * day;
  let index = Math.max(0, Math.floor((wallTime(after, formatter) - timing.anchor) / interval));
  let next = instantAt(timing.anchor + index * interval, formatter);
  while (next <= after) next = instantAt(timing.anchor + ++index * interval, formatter);
  return next;
}
