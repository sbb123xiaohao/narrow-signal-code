import type { MergePreview } from '../shared/contracts.js';
import { fileReviewDiff } from './file-review.js';
import { t } from './i18n.js';
import { E, api, btn, dialog, modal, titlebar } from './ui.js';
import { getView } from './state.js';

type Review = { id: string; session: string; preview: MergePreview; resolutions: Map<number, string> };
const reviews = new WeakMap<HTMLFormElement, Review>();

function resolved(review: Review) {
  const { segments } = review.preview;
  if (segments.some((segment, index) => typeof segment !== 'string' && !review.resolutions.has(index))) return null;
  return segments.map((segment, index) => typeof segment === 'string' ? segment : review.resolutions.get(index)).join('');
}

function restoreNewlines(value: string, template: string) {
  if (value === template.replace(/\r\n?/g, '\n')) return template;
  if (template.includes('\r\n') && !/[\r\n]/.test(template.replaceAll('\r\n', ''))) return value.replaceAll('\n','\r\n');
  // A textarea normalises every ending; a mixed file keeps each line's own when none was added or removed.
  const endings = template.match(/\r\n|\n|\r/g) ?? [], lines = value.split('\n');
  return lines.length === endings.length + 1 ? lines.slice(0, -1).map((line, index) => line + endings[index]).join('') + lines[lines.length - 1] : value;
}

export async function showMerge(id: string) {
  const session = getView().session.id;
  dialog(titlebar(t('mergeReview')) + `<p id="merge-loading" role="status">${E(t('mergeLoading'))}</p>`, true);
  const loading = document.getElementById('merge-loading')!;
  let preview: MergePreview;
  try { preview = await api<MergePreview>('edit/merge-preview', { id, session }); }
  catch (error) { loading.remove(); throw error; }
  if (!modal.open || !loading.isConnected || getView().session.id !== session) return;
  const conflicts = preview.segments.map((segment, index) => {
    if (typeof segment === 'string') return '';
    const before = `<details><summary>${E(t('mergeBase'))}</summary><pre><code>${E(segment.base)}</code></pre></details>`;
    return `<fieldset class="merge-conflict" data-conflict="${index}"><legend>${E(t('mergeConflict'))} · ${segment.line}</legend>
      <div class="splitdiff"><div><label>${E(t('mergeDisk'))}</label><pre><code>${E(segment.disk)}</code></pre></div>
      <div><label>${E(t('mergeProposal'))}</label><pre><code>${E(segment.proposal)}</code></pre></div></div>${before}
      <div class="actions"><button type="button" class="btn" data-merge-choice="disk">${E(t('mergeUseDisk'))}</button>
      <button type="button" class="btn" data-merge-choice="proposal">${E(t('mergeUseProposal'))}</button></div>
      <label class="field"><span>${E(t('mergeResolution'))}</span><textarea rows="3" spellcheck="false"></textarea></label></fieldset>`;
  }).join('');
  dialog(titlebar(t('mergeReview')) + `<form id="file-merge"><code class="merge-path">${E(preview.path)}</code>
    <p class="hint">${E(t(conflicts ? 'mergeNeedsResolution' : 'mergeReady'))}</p>
    ${conflicts}<details class="merge-result" ${conflicts ? '' : 'open'}><summary>${E(t('mergeResult'))}</summary><div class="merge-result-diff"></div></details>
    <div class="dialogactions">${btn('edit-merge', t('mergeReload'), 'refresh', 'btn', id)}<button class="btn primary" id="merge-apply" ${conflicts ? 'disabled' : ''}>${E(t('mergeApply'))}</button></div></form>`, true);
  const form = document.querySelector<HTMLFormElement>('#file-merge')!;
  const review = { id, session, preview, resolutions: new Map<number, string>() };
  reviews.set(form, review);
  const result = form.querySelector<HTMLDetailsElement>('.merge-result')!;
  const apply = form.querySelector<HTMLButtonElement>('#merge-apply')!;
  const paint = () => {
    const after = resolved(review);
    result.querySelector('.merge-result-diff')!.innerHTML = after === null
      ? '<p class="hint">' + E(t('mergeNeedsResolution')) + '</p>'
      : fileReviewDiff({ before: preview.disk, after });
  };
  result.addEventListener('toggle', () => { if (result.open) paint(); });
  if (result.open) paint();
  function remember(section: HTMLElement, choice: string) {
    review.resolutions.set(Number(section.dataset.conflict), choice);
    section.classList.add('resolved');
    apply.disabled = resolved(review) === null;
    if (result.open) result.open = false;
  }
  form.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-merge-choice]');
    if (!button) return;
    const section = button.closest<HTMLElement>('[data-conflict]')!;
    const segment = preview.segments[Number(section.dataset.conflict)];
    if (typeof segment === 'string') return;
    const choice = button.dataset.mergeChoice === 'disk' ? segment.disk : segment.proposal;
    section.querySelector('textarea')!.value = choice;
    remember(section, choice);
  });
  form.addEventListener('input', event => {
    const field = event.target;
    if (!(field instanceof HTMLTextAreaElement)) return;
    const section = field.closest<HTMLElement>('[data-conflict]')!;
    const index = Number(section.dataset.conflict);
    const segment = preview.segments[index];
    if (typeof segment === 'string') return;
    remember(section, restoreNewlines(field.value, review.resolutions.get(index) ?? (segment.disk || segment.proposal)));
  });
}

export async function applyMerge(form: HTMLFormElement) {
  const review = reviews.get(form);
  const content = review && resolved(review);
  if (!review || content == null) throw Error(t('mergeNeedsResolution'));
  await api('edit', { id: review.id, session: review.session, action: 'merge', revision: review.preview.revision, content });
}
