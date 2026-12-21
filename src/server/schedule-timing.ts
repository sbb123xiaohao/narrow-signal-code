import { randomUUID } from 'node:crypto';
import { Problem } from '../shared/contracts.js';
import { digest } from './files.js';
import { nextOccurrence, scheduleStart } from '../shared/schedules.js';
import type { ScheduleTiming } from '../shared/schedules.js';

// The caller keeps this key only for retries of the same submission. Scope it
// to the destination so a retry cannot pick another project's record.
export function creationId(kind:'reminder'|'schedule',project:string,request:unknown) {
  if(request===undefined)return randomUUID();
  if(typeof request!=='string'||!/^[a-zA-Z0-9_-]{16,80}$/.test(request))throw new Problem(400,'invalid_input');
  return kind+'-'+digest(JSON.stringify([project,request])).slice(0,32);
}

export function timingFrom(body: Record<string, unknown>, existing?:ScheduleTiming): ScheduleTiming {
  const repeat = body.repeat ?? 'once';
  if (repeat !== 'once' && repeat !== 'daily' && repeat !== 'weekly') throw new Problem(400, 'invalid_input');
  const timezone = body.timezone ?? 'UTC';
  if (typeof timezone !== 'string' || !timezone || timezone.length > 100) throw new Problem(400, 'invalid_time');
  const when = body.due;
  if (typeof when !== 'string' && (typeof when !== 'number' || !Number.isSafeInteger(when))) throw new Problem(400, 'invalid_time');
  try {
    const { due, anchor } = scheduleStart(when, timezone);
    const now = Date.now();
    if(existing){
      // A previous request may have completed and advanced a repeating job.
      if(existing.repeat!==repeat||existing.timezone!==timezone||
         (repeat==='once'?existing.due!==due:existing.anchor!==anchor))throw new Problem(409,'schedule_changed');
    }else if (due <= now || due > now + 10 * 365 * 86_400_000) throw new RangeError('Invalid due date');
    return { due, timezone, repeat, anchor: repeat === 'once' ? null : anchor };
  } catch (error) {
    if(error instanceof Problem)throw error;
    throw new Problem(400, 'invalid_time');
  }
}

export function resumeDue(timing: ScheduleTiming, now = Date.now()) {
  return timing.repeat !== 'once' && timing.due <= now ? nextOccurrence(timing, now) : timing.due;
}
