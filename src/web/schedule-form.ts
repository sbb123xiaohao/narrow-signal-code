import { localScheduleValue, repeatOptions } from '../shared/schedules.js';
import type { ScheduleTiming } from '../shared/schedules.js';
import { t } from './i18n.js';
import { E, api, date, modal, opts } from './ui.js';
import { field } from './modals.js';

type TimeFields = Omit<ScheduleTiming, 'anchor'>;
const localTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const submissions=new WeakMap<HTMLFormElement,{body:string;requestId:string}>();
export async function submitSchedule(form:HTMLFormElement, route:'schedule'|'reminder', payload:Record<string,unknown>){
  const edit=Boolean(form.dataset.id);
  const body=JSON.stringify(payload),last=submissions.get(form);
  const requestId=edit?undefined:last?.body===body?last.requestId:crypto.randomUUID();
  if(requestId)submissions.set(form,{body,requestId});
  const result=await api<{revision?:string}>(route,{...payload,requestId,action:edit?'edit':'add',
    id:form.dataset.id,expectedRevision:form.dataset.revision});
  submissions.delete(form);
  if(result.revision)form.dataset.revision=result.revision;
}

// Manual changes and periodic refreshes can return out of order. Compare
// completed requests so a slow poll cannot starve the list of updates.
let request = 0;
const displayed = new WeakMap<HTMLElement, number>();
export async function loadScheduleRows<T>(list: HTMLElement, route: string) {
  const ticket = ++request;
  const rows = await api<T[]>(route);
  if (!modal.open || !list.isConnected || (displayed.get(list) ?? 0) > ticket) return;
  displayed.set(list, ticket);
  return rows;
}

export function savedFormUnchanged(form: HTMLFormElement, submitted: FormData) {
  // A second edit should be compared against the most recent successful save.
  if (form.dataset.id) {
    for (const name of ['due','repeat']) {
      const field = form.elements.namedItem(name) as HTMLElement;
      field.dataset.original = String(submitted.get(name));
    }
  }
  const current = new FormData(form);
  return JSON.stringify([...current]) === JSON.stringify([...submitted]);
}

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
