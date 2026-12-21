import { editReviewKey, type Edit, type ReviewIssue } from '../shared/contracts.js';
import { t } from './i18n.js';
import { E, btn, count, icon } from './ui.js';
import { lineDiff } from '../shared/line-diff.js';

export function reviewIssueLabel(issue:ReviewIssue) {
  if (!issue.line) return t('patchSyntaxUnavailable')+'\n'+issue.path;
  const position=issue.path+' '+issue.line+':'+issue.column;
  return t('patchSyntaxIssue')+'\n'+[position,issue.code,issue.message].filter(Boolean).join(' · ');
}

function changedLines(edit: Pick<Edit, 'before' | 'after'>) {
  const lines = lineDiff(edit.before ?? '', edit.after ?? '');
  if (!lines) return null;
  const visible = new Set<number>();
  let added = 0;
  let removed = 0;
  for (const [i, line] of lines.entries()) {
    if (line.kind === 'same') continue;
    if (line.kind === 'add') added++;
    else removed++;
    for (let j = Math.max(0, i - 3); j < Math.min(lines.length, i + 4); j++) visible.add(j);
    if (visible.size > 450) return null;
  }
  if (!visible.size) return '<p class="hint">' + E(t('reviewNoLines')) + '</p>';
  const rows: string[] = [];
  const gap = '<div class="diff-gap" aria-label="' + E(t('reviewUnchanged')) + '">⋯</div>';
  let oldLine = 0;
  let newLine = 0;
  let skipped = false;
  for (const [i, line] of lines.entries()) {
    const oldNumber = line.kind === 'add' ? '' : ++oldLine;
    const newNumber = line.kind === 'remove' ? '' : ++newLine;
    if (!visible.has(i)) {
      skipped = true;
      continue;
    }
    if (skipped) rows.push(gap);
    skipped = false;
    const text = line.text.replace(/(?:\r\n?|\n)$/, '');
    const ending = line.kind === 'same' ? '' : line.text.endsWith('\r\n') ? 'CRLF' :
      line.text.endsWith('\r') ? 'CR' : line.text.endsWith('\n') ? '' : t('reviewNoNewline');
    const sign = line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' ';
    rows.push(`<div class="diff-row diff-${line.kind}"><span>${oldNumber}</span><span>${newNumber}</span><code>${sign} ${E(text)}${ending ? '<small>' + E(ending) + '</small>' : ''}</code></div>`);
  }
  if (skipped) rows.push(gap);
  return `<div class="diff-count"><span>+${count(added)} ${E(t('reviewAdded'))}</span><span>−${count(removed)} ${E(t('reviewRemoved'))}</span></div><div class="line-diff" tabindex="0" role="region" aria-label="${E(t('reviewDiff'))}">${rows.join('')}</div>`;
}

export function fileReviewDiff(edit: Pick<Edit, 'before' | 'after'>) {
  const diff = changedLines(edit);
  const full = `<div class="splitdiff"><div><label>${t('before')}</label><pre><code>${E(edit.before ?? '∅')}</code></pre></div><div><label>${t('after')}</label><pre><code>${E(edit.after ?? '∅')}</code></pre></div></div>`;
  if (diff === null) return `<p class="hint">${E(t('reviewLargeDiff'))}</p>${full}`;
  return diff + `<details class="diff-full"><summary>${E(t('reviewFullFiles'))}</summary>${full}</details>`;
}

export function fileReview(edit: Edit, open = edit.status === 'pending') {
  const controls = edit.status === 'pending'
    ? btn('edit-apply', t('apply'), 'check', 'btn primary', edit.id) + btn('edit-reject', t('reject'), '', 'btn', edit.id) +
      (edit.before !== null && edit.after !== null ? btn('edit-merge', t('mergeReview'), '', 'btn', edit.id) : '')
    : edit.status === 'applied' ? btn('edit-undo', t('undo'), '', 'btn', edit.id) : '';
  const kind = edit.before === null ? t('reviewNewFile') : edit.after === null ? t('reviewDeletedFile') : '';
  const warning=edit.status==='pending' && edit.reviewIssue
    ? `<p class="panel-help" role="alert">${E(reviewIssueLabel(edit.reviewIssue))}</p>` : '';
  return `<details class="review file-review" data-edit-id="${E(edit.id)}" ${open ? 'open' : ''}><summary>${icon('code', 16)} <b>${E(edit.path)}</b> ${kind ? '<small>' + E(kind) + '</small>' : ''} <small>${E(t(edit.status))}</small></summary>${warning}<div class="file-diff"${open ? ' data-loaded' : ''}>${open ? fileReviewDiff(edit) : ''}</div>${controls ? '<div class="actions">' + controls + '</div>' : ''}</details>`;
}

export function loadFileReview(details: HTMLDetailsElement, edits: Edit[]) {
  const content = details.querySelector('.file-diff:not([data-loaded])');
  const edit = edits.find(row => row.id === details.dataset.editId);
  if (content && edit) {
    content.innerHTML = fileReviewDiff(edit);
    content.setAttribute('data-loaded', '');
  }
}

function fileReviewGroup(key: string, edits: Edit[]) {
  if (edits.length === 1) return fileReview(edits[0]);
  const pending = edits.filter(edit => edit.status === 'pending').length;
  const applied = edits.filter(edit => edit.status === 'applied').length;
  const action = (id: string, n: number, image = '', style = 'btn') =>
    btn('edits-' + id, t('reviewBatch-' + id) + ' (' + count(n) + ')', image, style, key);
  const actions = (pending ? action('apply', pending, 'check', 'btn primary') + action('reject', pending) : '') +
    (applied ? action('undo', applied) : '');
  return `<section class="edit-group" data-review-message="${E(edits[0].message ?? '')}"><div class="sectitle"><h3>${icon('code', 16)} ${E(t('edit'))}</h3><span class="numeral">${count(edits.length)} ${E(t('reviewFiles'))}</span></div>${edits.map(edit => fileReview(edit, false)).join('')}${actions ? '<div class="actions">' + actions + '</div>' : ''}</section>`;
}

export function fileReviewGroups(edits: Edit[]) {
  const groups = new Map<string, Edit[]>();
  for (const edit of edits) {
    const key = editReviewKey(edit);
    const group = groups.get(key) ?? [];
    group.push(edit);
    groups.set(key, group);
  }
  return [...groups].map(([key, group]) => fileReviewGroup(key, group)).join('');
}
