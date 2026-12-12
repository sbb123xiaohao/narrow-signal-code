import { localScheduleValue, repeatOptions } from '../shared/schedules.js';
import type { ScheduleTiming } from '../shared/schedules.js';
import { t } from './i18n.js';
import { E, date, opts } from './ui.js';
import { field } from './modals.js';

type TimeFields = Omit<ScheduleTiming, 'anchor'>;
const localTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export function scheduleFields(row?: TimeFields) {
  const timezone = row && row.repeat !== 'once' ? row.timezone : localTimezone();
  const due = row ? localScheduleValue(row.due, timezone) : '';
  const repeat = row?.repeat ?? 'once';
  return `<div class="fieldgrid">
    ${field('due',`<input required type="datetime-local" name="due" value="${E(due)}" data-original="${E(due)}">`)}
    ${field('scheduleRepeat',`<select name="repeat" data-original="${E(repeat)}">${opts(repeatOptions.map(option=>[option,t('scheduleRepeat-'+option)]),repeat)}</select>`)}</div>
    <input type="hidden" name="timezone" value="${E(timezone)}"><p class="hint schedule-zone">${E(t('scheduleTimezone'))} · ${E(timezone)}</p>`;
}

export function submittedTiming(form: HTMLFormElement, fields: FormData) {
  const due = String(fields.get('due'));
  const repeat = String(fields.get('repeat'));
  const dueInput = form.elements.namedItem('due') as HTMLInputElement;
  const repeatInput = form.elements.namedItem('repeat') as HTMLSelectElement;
  if (form.dataset.id && dueInput.dataset.original === due && repeatInput.dataset.original === repeat) return {};
  return { due, repeat, timezone: fields.get('timezone') };
}

export function scheduleDate(row: TimeFields) {
  if (row.repeat === 'once') return date(row.due);
  return date(row.due, row.timezone) + ' · ' + t('scheduleRepeat-' + row.repeat) + ' · ' + row.timezone;
}
