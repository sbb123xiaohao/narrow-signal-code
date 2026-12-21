import { sessionArchiveLimit, type SessionRemoval } from '../shared/session-archive.js';
import { err, t } from './i18n.js';
import { E, api, btn, core, dialog, downloadBlob, guardDialogLoad, headers, sessionName, titlebar } from './ui.js';
import { getView } from './state.js';

export function showSessionArchive() {
  dialog(titlebar(t('sessionArchive')) + `<p class="hint">${E(t('sessionArchiveHelp'))}</p><div class="actions archive-actions">
    ${btn('session-export-archive', t('sessionExportJson'), 'down', 'btn', 'json')}
    ${btn('session-export-archive', t('sessionExportMarkdown'), 'down', 'btn', 'md')}
    ${btn('session-import-archive', t('sessionImportJson'), 'files', 'btn primary')}</div>`);
}

// A download first has to read the archive. Keep the destructive action and
// export mutually exclusive until the snapshot has reached the browser.
export function holdRemovalActions(element?:HTMLElement) {
  const section=element?.closest<HTMLElement>('.session-removal');
  const controls=section ? [...section.querySelectorAll<HTMLButtonElement>('button:enabled:not([data-act=close])')]
    : element instanceof HTMLButtonElement ? [element] : [];
  section?.closest('dialog')?.querySelector('#form-error')?.remove();
  for(const control of controls)control.disabled=true;
  return ()=>{for(const control of controls)control.disabled=false;};
}

export async function confirmRemoval(kind:'delete'|'clear',hasDraft:()=>boolean) {
  const current=guardDialogLoad();
  const id=getView().session.id;
  const info=await api<SessionRemoval>('session/removal?id='+encodeURIComponent(id))
    .catch(error=>{if(current())throw error;});
  if(!info||!current()||getView()?.session.id!==id)return;
  const counts=[t('removalMessages')+' '+info.messages,t('tasks')+' '+info.tasks];
  if(info.schedules)counts.push(t('scheduledMessages')+' '+info.schedules);
  if(info.applied)counts.push(t('removalApplied')+' '+info.applied);
  dialog(titlebar(t(kind))+`<section class="session-removal" data-revision="${E(info.revision)}" data-session="${E(id)}">
    <h3><bdi>${E(sessionName(info))}</bdi></h3>
    <p class="hint">${E(counts.join(' · '))}</p>
    <p>${E(t('confirmClear'))}</p>
    ${hasDraft()?'<p class="removal-draft">'+E(t('removalDraft'))+'</p>':''}
    ${info.applied?'<p>'+E(t('removalFiles'))+'</p>':''}
    ${info.schedules?'<p>'+E(t(kind==='clear'?'removalKeepSchedules':'removalDeleteSchedules'))+'</p>':''}
    ${info.linked?'<p>'+E(t('removalSync'))+'</p>':''}
    <p class="hint">${E(t('removalBackup'))}</p>
    ${btn('session-export-archive',t('sessionExportJson'),'down','btn','json')}
    <div class="dialogactions">${btn('close',t('cancel'),'','btn')}${btn('do-'+kind,t(kind),'trash','btn primary',id)}</div>
  </section>`);
}

export async function downloadSessionArchive(format: string) {
  if (format !== 'json' && format !== 'md') throw Error(t('error'));
  const target = core;
  const id = getView().session.id;
  const params = new URLSearchParams({ id, format });
  const result = await fetch('/api/session/archive?' + params, { headers: headers(target) });
  if (!result.ok) {
    const error = await result.json();
    throw Error(err(error.code, error.detail));
  }
  downloadBlob(await result.blob(), 'nuvora-' + target + '-' + id.slice(0, 8) + '.' + format);
}

export async function uploadSessionArchive(file: File): Promise<{ id: string }> {
  if (file.size > sessionArchiveLimit) throw Error(err('session_archive_large'));
  const result = await fetch('/api/session/import', { method: 'POST', headers: headers(), body: file });
  const data = await result.json();
  if (!result.ok) throw Error(err(data.code, data.detail));
  return data;
}
