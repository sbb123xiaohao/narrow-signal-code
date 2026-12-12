import { sessionArchiveLimit } from '../shared/session-archive.js';
import { err, t } from './i18n.js';
import { E, btn, core, dialog, downloadBlob, headers, titlebar } from './ui.js';
import { getView } from './state.js';

export function showSessionArchive() {
  dialog(titlebar(t('sessionArchive')) + `<p class="hint">${E(t('sessionArchiveHelp'))}</p><div class="actions archive-actions">
    ${btn('session-export-archive', t('sessionExportJson'), 'down', 'btn', 'json')}
    ${btn('session-export-archive', t('sessionExportMarkdown'), 'down', 'btn', 'md')}
    ${btn('session-import-archive', t('sessionImportJson'), 'files', 'btn primary')}</div>`);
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
