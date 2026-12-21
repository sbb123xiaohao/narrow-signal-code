import { err, lang, t } from './i18n.js';
import { api, btn, date, dialog, E, guardDialogLoad, ib, modal, opts, sessionName, titlebar } from './ui.js';
import { field } from './modals.js';
import { getBoot, getView, provider } from './state.js';
import { loadScheduleRows, savedFormUnchanged, scheduleDate, scheduleFields, submittedTiming, submitSchedule } from './schedule-form.js';
import type { ScheduledMessage } from '../shared/contracts.js';
import type { ScheduleRun } from '../shared/schedules.js';

const statuses = { pending: 'pending', running: 'processing', done: 'scheduleDone', failed: 'error', paused: 'schedulePaused' };
const rendered = new WeakMap<HTMLElement, string>();
const runsPane = 'schedule-run-list';

function resultButton(session: string | null, message: string | null) {
  return session && message ? btn('history-open', t('scheduleResult'), 'arrow', 'textbtn', session + '|' + message) : '';
}

export async function refreshScheduledMessages() {
  const list = document.getElementById('scheduled-list');
  if (!modal.open || !list) return;
  const rows = await loadScheduleRows<ScheduledMessage>(list,'schedules');
  if (!rows) return;
  const signature = JSON.stringify(rows);
  if (rendered.get(list) === signature) return;
  list.innerHTML = rows.map(row => {
    const available = row.status !== 'running' && row.status !== 'done';
    const label = row.queued ? 'scheduleQueued' : statuses[row.status];
    const pause = row.status === 'paused' ? 'resume' : 'pause';
    return `<article class="scheduled-row" data-revision="${E(row.revision)}">
      <p class="scheduled-text">${E(row.text)}</p>
      <small>${E(sessionName({title:row.sessionTitle,main:row.sessionMain}))} · ${E(scheduleDate(row))} · ${E(row.providerName)} / ${E(row.model)}</small>
      <div class="actions scheduled-actions">
        <b>${t(label)}</b>${resultButton(row.resultSession, row.message)}
        ${btn('scheduled-history',t('scheduleHistory'),'clock','textbtn',row.id)}
        ${available && !row.queued ? btn('scheduled-edit',t('scheduleEdit'),'code','textbtn',row.id) : ''}
        ${available ? btn('scheduled-'+pause,t(pause==='pause'?'schedulePause':'scheduleResume'),'','textbtn',row.id) : ''}
        ${row.status==='pending' && !row.queued ? btn('scheduled-run',t('scheduleRunNow'),'up','textbtn',row.id) : ''}
        ${row.status==='failed' ? btn('scheduled-retry',t('retry'),'refresh','textbtn',row.id) : ''}
        ${row.status!=='running' ? ib('scheduled-remove',t('remove'),'close',row.id) : ''}
      </div>${row.error ? '<small class="scheduled-error">'+E(err(row.error))+'</small>' : ''}</article>`;
  }).join('') || '<p class="hint">'+t('scheduleEmpty')+'</p>';
  rendered.set(list, signature);
}

export async function scheduledMessages(id = '') {
  let editing: ScheduledMessage | undefined;
  if (id) {
    const current = guardDialogLoad();
    const rows = await api<ScheduledMessage[]>('schedules').catch(error => { if (current()) throw error; });
    if (!rows || !current()) return;
    editing = rows.find(row => row.id === id);
    if (!editing) throw Error(t('error'));
  }
  const p = provider();
  const sessions = getBoot().sessions.map(s=>[s.id,sessionName(s)]);
  // A newly created destination may not be in this tab's sidebar yet.
  // Never let the browser silently select a different recipient.
  if(editing){
    const label=sessionName({title:editing.sessionTitle,main:editing.sessionMain});
    const entry=sessions.find(([id])=>id===editing!.session);
    if(entry)entry[1]=label;
    else sessions.push([editing.session,label]);
  }
  const savedModel = editing ? E(editing.providerName) + ' / ' + E(editing.model) : E(p.name) + ' / ' + E(p.model);
  dialog(titlebar(t(editing ? 'scheduleEdit' : 'scheduledMessages')) + `
    <div class="actions">${btn('reminders',t('reminders'),'clock','textbtn')}</div>
    <p class="hint">${t('scheduleHint')}</p>
    ${p.model || editing ? `<form id="schedule-form" data-provider="${E(p.id)}" data-base="${E(p.base)}" data-model="${E(p.model)}" ${editing ? 'data-id="'+E(editing.id)+'" data-revision="'+E(editing.revision)+'"' : ''}>
      ${field('schedulePrompt',`<textarea name="text" rows="3" maxlength="8000" required>${E(editing?.text ?? '')}</textarea>`)}
      ${field('scheduleSession','<select name="session">'+opts(sessions,editing?.session ?? getView().session.id)+'</select>')}
      ${scheduleFields(editing)}
      <p class="hint">${t('model')} · ${savedModel}</p>
      ${editing && p.model ? `<label class="checkrow"><input type="checkbox" name="use-current"><span>${E(t('scheduleUseCurrentModel'))} · ${E(p.name)} / ${E(p.model)}</span></label>` : ''}
      <div class="actions"><button class="btn primary" type="submit">${t(editing ? 'save' : 'add')}</button>
        ${editing ? btn('scheduled-messages',t('cancel'),'','btn') : ''}</div>
    </form>` : `<p class="hint">${E(err('model_required'))}</p>${btn('models',t('models'),'model')}`}
    <div id="scheduled-list" class="subsect"></div>`);
  await refreshScheduledMessages();
}

export async function saveSchedule(form: HTMLFormElement, fields: FormData) {
  const button = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
  if (button.disabled) return;
  button.disabled = true;
  try {
    await submitSchedule(form,'schedule',{
      session: fields.get('session'), text: fields.get('text'), locale: lang(),
      provider: form.dataset.provider, base: form.dataset.base, model: form.dataset.model, useCurrent: fields.has('use-current'),
      ...submittedTiming(form, fields) });
    if (!modal.open || !form.isConnected) return;
    if (savedFormUnchanged(form, fields)) {
      if (form.dataset.id) return await scheduledMessages();
      form.reset();
    }
    await refreshScheduledMessages();
  } finally { button.disabled = false; }
}

async function refreshRuns() {
  const list = document.getElementById(runsPane);
  if (!modal.open || !list) return;
  const rows = await loadScheduleRows<ScheduleRun>(list,'schedule/runs?id=' + encodeURIComponent(list.dataset.id!));
  if (!rows) return;
  const signature = JSON.stringify(rows);
  if (rendered.get(list) === signature) return;
  list.innerHTML = rows.map(run => `<article class="scheduled-row">
    <p><b>${t(statuses[run.status])}</b> · ${date(run.finished ?? run.started ?? run.due)}
      ${run.manual ? ' · '+E(t('scheduleManual')) : ''}</p>
    ${run.error ? '<small class="scheduled-error">'+E(err(run.error))+'</small>' : ''}
    ${resultButton(run.session, run.message)}</article>`).join('') || '<p class="hint">'+E(t('scheduleNoRuns'))+'</p>';
  rendered.set(list, signature);
}

export async function scheduleHistory(id: string) {
  dialog(titlebar(t('scheduleHistory')) + `<div class="actions">${btn('scheduled-messages',t('scheduledMessages'),'clock','textbtn')}</div>
    <div id="${runsPane}" class="subsect" data-id="${E(id)}"></div>`);
  await refreshRuns();
}

setInterval(() => {
  void refreshScheduledMessages().catch(()=>{});
  void refreshRuns().catch(()=>{});
}, 5_000);
