import { Problem } from '../shared/contracts.js';
import { nextOccurrence, scheduleStart } from '../shared/schedules.js';
import type { ScheduleTiming } from '../shared/schedules.js';

export function timingFrom(body: Record<string, unknown>): ScheduleTiming {
  const repeat = body.repeat ?? 'once';
  if (repeat !== 'once' && repeat !== 'daily' && repeat !== 'weekly') throw new Problem(400, 'invalid_input');
  const timezone = body.timezone ?? 'UTC';
  if (typeof timezone !== 'string' || !timezone || timezone.length > 100) throw new Problem(400, 'invalid_time');
  const when = body.due;
  if (typeof when !== 'string' && (typeof when !== 'number' || !Number.isSafeInteger(when))) throw new Problem(400, 'invalid_time');
  try {
    const { due, anchor } = scheduleStart(when, timezone);
    const now = Date.now();
    if (due <= now || due > now + 10 * 365 * 86_400_000) throw new RangeError('Invalid due date');
    return { due, timezone, repeat, anchor: repeat === 'once' ? null : anchor };
  } catch { throw new Problem(400, 'invalid_time'); }
}

export function resumeDue(timing: ScheduleTiming, now = Date.now()) {
  return timing.repeat !== 'once' && timing.due <= now ? nextOccurrence(timing, now) : timing.due;
}
