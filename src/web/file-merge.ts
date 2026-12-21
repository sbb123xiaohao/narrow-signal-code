import type { MergeConflict, MergePreview } from '../shared/contracts.js';
import { joinMergeLines, restoreNewlines } from '../shared/merge-text.js';
import { fileReviewDiff } from './file-review.js';
import { t } from './i18n.js';
import { E, api, btn, dialog, modal, titlebar } from './ui.js';
import { getView } from './state.js';

type Resolution = { value: string; template: string; boundary?: 'keep' | 'join' };
type Draft = { conflict: MergeConflict; choice: Resolution };
type Review = { id: string; session: string; preview: MergePreview; resolutions: Map<number, Resolution>; drafts: Map<number, Draft> };
const reviews = new WeakMap<HTMLFormElement, Review>();

function complete(review: Review) {
  return review.preview.segments.every((segment, index) => typeof segment === 'string' || review.resolutions.has(index));
}

function resolved(review: Review) {
  if (!complete(review)) return null;
  const fallback = review.preview.disk.match(/\r\n?|\n/)?.[0];
  return joinMergeLines(review.preview.segments.map((segment, index) => {
    if (typeof segment === 'string') return segment;
    const { value, template, boundary } = review.resolutions.get(index)!;
    return restoreNewlines(boundary === 'keep' ? value + '\n' : value, template, fallback);
  }));
}

export function lockMerge(form: HTMLFormElement) {
  const controls = form.querySelectorAll<HTMLButtonElement | HTMLTextAreaElement>('button:enabled, textarea:enabled');
  form.setAttribute('aria-busy', 'true');
  controls.forEach(control => { control.disabled = true; });
  return () => {
    form.removeAttribute('aria-busy');
    controls.forEach(control => { control.disabled = false; });
  };
}

// The base line is stable across edits to the working file. Carry a decision
// forward only if all three versions of that exact conflict still agree.
function restoreReview(review: Review, previous: Review) {
  review.drafts = new Map(previous.drafts);
  const conflicts = new Map<number, number>();
  review.preview.segments.forEach((segment, index) => {
    if (typeof segment !== 'string') conflicts.set(segment.line, index);
  });
  for (const [index, choice] of previous.resolutions) {
    const conflict = previous.preview.segments[index];
    if (typeof conflict === 'string') continue;
    const at = conflicts.get(conflict.line);
    const next = at === undefined ? undefined : review.preview.segments[at];
    if (at !== undefined && next && typeof next !== 'string' && next.base === conflict.base &&
        next.disk === conflict.disk && next.proposal === conflict.proposal &&
        (index === previous.preview.segments.length - 1) === (at === review.preview.segments.length - 1)) {
      review.resolutions.set(at, choice);
      review.drafts.delete(conflict.line);
    } else review.drafts.set(conflict.line, { conflict, choice });
  }
}

export async function showMerge(id: string, source?: HTMLFormElement | null) {
  const session = getView().session.id;
  const previous = source && reviews.get(source);
  const status = `<p id="merge-loading" role="status">${E(t('mergeLoading'))}</p>`;
  let unlock: (() => void) | undefined;
  if (source && previous) {
    if (previous.id !== id || previous.session !== session || source.getAttribute('aria-busy') === 'true') return;
    unlock = lockMerge(source);
    modal.querySelector('#form-error')?.remove();
    source.querySelector('.dialogactions')!.insertAdjacentHTML('beforebegin', status);
  } else dialog(titlebar(t('mergeReview')) + status, true);
  const loading = document.getElementById('merge-loading')!;
  const current = () => modal.open && loading.isConnected && getView()?.session.id === session;
  let preview: MergePreview;
  try {
    preview = await api<MergePreview>('edit/merge-preview', { id, session });
    if (!current()) return;
  }
  catch (error) {
    if (current()) throw error;
    return;
  } finally {
    unlock?.();
    loading.remove();
  }
  const review: Review = { id, session, preview, resolutions: new Map(), drafts: new Map() };
  if (previous && previous.preview.path === preview.path) restoreReview(review, previous);
  const drafts = review.drafts.size ? `<details class="merge-drafts"><summary>${E(t('mergeDrafts'))} · ${review.drafts.size}</summary>
    ${[...review.drafts.values()].map(({conflict,choice}) =>
      `<p>${E(t('mergeConflict'))} · ${conflict.line}</p><pre><code>${E(choice.value || t('mergeRemove'))}</code></pre>`).join('')}</details>` : '';
  let total = 0;
  const conflicts = preview.segments.map((segment, index) => {
    if (typeof segment === 'string') return '';
    total++;
    const old = review.drafts.get(segment.line);
    const reuse = old && old.conflict.base === segment.base && old.conflict.proposal === segment.proposal;
    const before = `<details><summary>${E(t('mergeBase'))}</summary><pre><code>${E(segment.base)}</code></pre></details>`;
    return `<fieldset class="merge-conflict" data-conflict="${index}"><legend>${E(t('mergeConflict'))} · ${segment.line}<span></span></legend>
      <div class="splitdiff"><div><label>${E(t('mergeDisk'))}</label><pre><code>${E(segment.disk)}</code></pre></div>
      <div><label>${E(t('mergeProposal'))}</label><pre><code>${E(segment.proposal)}</code></pre></div></div>${before}
      <div class="actions"><button type="button" class="btn" data-merge-choice="disk">${E(t('mergeUseDisk'))}</button>
      <button type="button" class="btn" data-merge-choice="proposal">${E(t('mergeUseProposal'))}</button>
      ${reuse ? `<button type="button" class="btn" data-merge-choice="draft">${E(t('mergeReuse'))}</button>` : ''}
      <button type="button" class="btn" data-merge-choice="remove">${E(t('mergeRemove'))}</button></div>
      <label class="field"><span>${E(t('mergeResolution'))}</span><textarea rows="3" spellcheck="false"></textarea></label>
      <div class="merge-boundary" hidden><span class="hint"></span><button class="btn" type="button"></button></div></fieldset>`;
  }).join('');
  dialog(titlebar(t('mergeReview')) + `<form id="file-merge"><code class="merge-path">${E(preview.path)}</code>
    <p class="hint">${E(t(conflicts ? 'mergeNeedsResolution' : 'mergeReady'))}</p>
    ${total > 1 ? `<div class="actions"><span class="merge-count" role="status"></span>
      <button class="btn" type="button" data-merge-next>${E(t('mergeNext'))}</button></div>` : ''}
    ${drafts}${conflicts}<details class="merge-result" ${conflicts ? '' : 'open'}><summary>${E(t('mergeResult'))}</summary><div class="merge-result-diff"></div></details>
    <div class="dialogactions">${btn('edit-merge', t('mergeReload'), 'refresh', 'btn', id)}<button class="btn primary" id="merge-apply" ${conflicts ? 'disabled' : ''}>${E(t('mergeApply'))}</button></div></form>`, true);
  const form = document.querySelector<HTMLFormElement>('#file-merge')!;
  reviews.set(form, review);
  const result = form.querySelector<HTMLDetailsElement>('.merge-result')!;
  const apply = form.querySelector<HTMLButtonElement>('#merge-apply')!;
  const next = form.querySelector<HTMLButtonElement>('[data-merge-next]');
  const count = form.querySelector('.merge-count');
  function progress() {
    apply.disabled = !complete(review);
    if (count) count.textContent = t('mergeResolved') + ' · ' + review.resolutions.size + '/' + total;
    if (next) next.disabled = !apply.disabled;
  }
  next?.addEventListener('click', () => form.querySelector<HTMLTextAreaElement>('.merge-conflict:not(.resolved) textarea')?.focus());
  const paint = () => {
    const after = resolved(review);
    result.querySelector('.merge-result-diff')!.innerHTML = after === null
      ? '<p class="hint">' + E(t('mergeNeedsResolution')) + '</p>'
      : fileReviewDiff({ before: preview.disk, after });
  };
  result.addEventListener('toggle', () => { if (result.open) paint(); });
  if (result.open) paint();
  function remember(section: HTMLElement, choice: Resolution) {
    review.resolutions.set(Number(section.dataset.conflict), choice);
    section.classList.add('resolved');
    section.querySelector('legend span')!.textContent = ' · ' + t(choice.value ? 'mergeResolved' : 'mergeRemoving');
    const boundary = section.querySelector<HTMLElement>('.merge-boundary')!;
    boundary.hidden = !choice.boundary;
    if (choice.boundary) {
      const keep = choice.boundary === 'keep';
      boundary.querySelector('span')!.textContent = t(keep ? 'mergeKeepsLine' : 'mergeJoinsLine');
      const action = boundary.querySelector('button')!;
      action.dataset.mergeBoundary = keep ? 'join' : 'keep';
      action.textContent = t(keep ? 'mergeJoin' : 'mergeKeep');
    }
    progress();
    if (result.open) result.open = false;
  }
  for (const [index, choice] of review.resolutions) {
    const section = form.querySelector<HTMLElement>(`[data-conflict="${index}"]`)!;
    section.querySelector('textarea')!.value = choice.value;
    remember(section, choice);
  }
  progress();
  form.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-merge-choice], [data-merge-boundary]');
    if (!button) return;
    const section = button.closest<HTMLElement>('[data-conflict]')!;
    const index = Number(section.dataset.conflict);
    const segment = preview.segments[index];
    if (typeof segment === 'string') return;
    const boundary = button.dataset.mergeBoundary;
    if (boundary === 'keep' || boundary === 'join') {
      const choice = review.resolutions.get(index);
      if (choice?.boundary) remember(section, { ...choice, boundary });
      return;
    }
    const choice = button.dataset.mergeChoice;
    if (choice === 'draft') {
      const draft = review.drafts.get(segment.line);
      if (!draft) return;
      section.querySelector('textarea')!.value = draft.choice.value;
      const keep = index + 1 < preview.segments.length && draft.choice.value && !draft.choice.value.endsWith('\n');
      remember(section, { ...draft.choice, boundary: keep ? draft.choice.boundary ?? 'keep' : undefined });
      return;
    }
    const text = choice === 'disk' ? segment.disk : choice === 'proposal' ? segment.proposal : '';
    const field = section.querySelector('textarea')!;
    field.value = text;
    remember(section, { value: field.value, template: text || segment.disk || segment.proposal || segment.base });
  });
  form.addEventListener('input', event => {
    const field = event.target;
    if (!(field instanceof HTMLTextAreaElement)) return;
    const section = field.closest<HTMLElement>('[data-conflict]')!;
    const index = Number(section.dataset.conflict);
    const segment = preview.segments[index];
    if (typeof segment === 'string') return;
    const previous = review.resolutions.get(index);
    const value = field.value;
    const needsBreak = index + 1 < preview.segments.length && value && !value.endsWith('\n');
    remember(section, {
      value, template: previous?.template || segment.disk || segment.proposal || segment.base,
      boundary: needsBreak ? previous?.boundary ?? 'keep' : undefined,
    });
  });
}

export async function applyMerge(form: HTMLFormElement) {
  const review = reviews.get(form);
  const content = review && resolved(review);
  if (!review || content == null) throw Error(t('mergeNeedsResolution'));
  await api('edit', { id: review.id, session: review.session, action: 'merge', revision: review.preview.revision, content });
}
