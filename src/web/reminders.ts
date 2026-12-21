import { api, btn, date, dialog, E, guardDialogLoad, ib, modal, titlebar, toast } from './ui.js';
import { t } from './i18n.js';
import { workspace } from './state.js';
import { loadScheduleRows, savedFormUnchanged, scheduleDate, scheduleFields, submittedTiming, submitSchedule } from './schedule-form.js';
import type { Reminder } from '../shared/schedules.js';

let checking = false;
const painted = new WeakMap<HTMLElement, string>();

function paint(list: HTMLElement, rows: Reminder[]) {
  const signature = JSON.stringify(rows);
  if (painted.get(list) === signature) return;
  painted.set(list, signature);
  list.innerHTML = rows.map(row => {
    const delivered = row.repeat === 'once' && row.lastDelivered !== null;
    const status = row.paused ? t('schedulePaused') : delivered ? t('reminderDelivered') : '';
    const last = row.repeat !== 'once' && row.lastDelivered !== null ? t('reminderLast') + ' · ' + date(row.lastDelivered) : '';
    return `<div class="reminder-row" data-revision="${E(row.revision)}"><span><b>${E(row.title)}</b><small>${E(scheduleDate(row))}${status ? ' · ' + E(status) : ''}</small>
      ${last ? '<small>'+E(last)+'</small>' : ''}</span><div class="actions reminder-actions">
      ${ib('reminder-edit',t('scheduleEdit'),'code',row.id)}
      ${delivered ? '' : ib(row.paused ? 'reminder-resume' : 'reminder-pause',t(row.paused ? 'scheduleResume' : 'schedulePause'),row.paused ? 'check' : 'stop',row.id)}
      ${ib('reminder-remove',t('remove'),'close',row.id)}</div></div>`;
  }).join('');
}

export async function refreshReminders() {
  const list = document.getElementById('reminder-list');
  if (!modal.open || !list) return;
  const rows = await loadScheduleRows<Reminder>(list, 'reminders');
  if (rows) paint(list, rows);
}

export async function reminders(id = '', stillEditing?: () => boolean) {
  const current = guardDialogLoad();
  const result = await Promise.all([
    api<Reminder[]>('reminders'), api<{ enabled: boolean; supported: boolean }>('reminder/desktop'),
  ]).catch(error => { if (current()) throw error; });
  if (!result || !current()) return;
  if (stillEditing?.()) return refreshReminders();
  const [rows, desktop] = result;
  const editing = id ? rows.find(row => row.id === id) : undefined;
  if (id && !editing) throw Error(t('error'));
  dialog(titlebar(t(editing ? 'scheduleEdit' : 'reminders')) + `<p class="hint">${t('remindersHint')}</p>
    <div class="actions">${btn('scheduled-messages',t('scheduledMessages'),'clock')}</div>
    ${desktop.supported ? `<div id="reminder-settings"><label class="checkrow"><input type="checkbox" data-act="reminder-native" ${desktop.enabled?'checked':''}><span>${t('nativeReminders')}</span></label><p class="hint">${t('nativeRemindersHint')}</p></div>` : ''}
    <form id="reminder-form" ${editing ? 'data-id="'+E(editing.id)+'" data-revision="'+E(editing.revision)+'"' : ''}>
      <label class="field"><span>${t('reminderName')}</span><input name="title" required maxlength="240" value="${E(editing?.title ?? '')}"></label>
      ${scheduleFields(editing)}
      <div class="actions"><button class="btn primary" type="submit">${t(editing ? 'save' : 'add')}</button>
      ${editing ? btn('reminders',t('cancel'),'','btn') : ''}</div>
    </form><div id="reminder-list" class="backups subsect"></div>`);
  paint(document.getElementById('reminder-list')!, rows);
}

export async function saveReminder(form: HTMLFormElement, fields: FormData) {
  const button = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
  if (button.disabled) return;
  button.disabled = true;
  try {
    await submitSchedule(form,'reminder',{
      title: fields.get('title'), ...submittedTiming(form, fields) });
    if (!modal.open || !form.isConnected) return;
    if (savedFormUnchanged(form, fields)) {
      if (form.dataset.id) return await reminders('', () => !savedFormUnchanged(form, fields));
      form.reset();
    }
    await refreshReminders();
  } finally { button.disabled = false; }
}

export async function checkReminders() {
  if (!workspace().boot()?.project || checking) return;
  checking = true;
  try {
    const alerts = await api<{ title: string }[]>('reminder', { action: 'collect' });
    if (alerts.length) toast(t('reminders') + ' · ' + alerts.map(row => row.title).join(' · '));
    await refreshReminders();
  } catch {/* A closed local service is handled by the next user action. */}
  finally { checking = false; }
}
setInterval(() => void checkReminders(), 15_000);
