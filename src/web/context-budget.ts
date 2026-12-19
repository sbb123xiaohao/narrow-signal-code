import type { ContextBudget, ContextUsage } from '../shared/contracts.js';
import { t } from './i18n.js';
import { E, api, btn, count, dialog, icon, modal, titlebar } from './ui.js';

function omitted(usage: ContextUsage) {
  if (!usage.omittedMessages) return '';
  return usage.omittedTurns
    ? t('budgetOmittedTurns') + ' · ' + count(usage.omittedTurns) + ' / ' + t('omitted') + ' · ' + count(usage.omittedMessages)
    : t('omitted') + ' · ' + count(usage.omittedMessages);
}

export function contextUsageLabel(usage: ContextUsage) {
  return '<span class="turn-context"><span>' + E(t('budgetEstimate')) + ' <b>≈' + count(usage.estimatedInput) + '</b></span>' +
    (usage.omittedMessages ? '<span>' + E(omitted(usage)) + '</span>' : '') + '</span>';
}

export async function showContextBudget(request: () => unknown) {
  dialog(titlebar(t('contextBudget')) + `<div id="context-budget" aria-busy="true"><p role="status">${E(t('budgetChecking'))}</p></div>`);
  const panel = document.getElementById('context-budget')!;
  const settings = (historyTooLong = false) => `<div class="dialogactions">
    ${btn('models', t('models'), 'model')}
    ${historyTooLong ? `<button type="button" class="btn primary" data-act="settings" data-search-target="[name=trim]">
      ${icon('settings')} ${E(t('preferencesChat'))}</button>` : ''}
  </div>`;
  try {
    const budget = await api<ContextBudget>('prompt/context', request());
    if (!panel.isConnected || !modal.open) return;
    const {parts} = budget;
    const state = !budget.localLimit ? 'budgetLimitOff' : budget.blocker === 'current' ? 'budgetCurrentOver' :
      budget.blocker === 'history' ? 'budgetHistoryOver' : 'budgetFits';
    const metric = (label: string, value: number) => `<div><dt>${E(t(label))}</dt><dd>${count(value)}</dd></div>`;
    panel.innerHTML = `<div class="budget-model"><code>${E(budget.model)}</code><span class="hint">${E(t('budgetApproximate'))}</span></div>
      <p class="budget-status" data-over="${Boolean(budget.blocker)}" role="status">${E(t(state))}</p>
      ${budget.hasText ? '' : '<p class="hint">' + E(t('budgetEmptyDraft')) + '</p>'}
      <dl class="budget-totals">${metric('budgetEstimate', budget.estimatedInput)}${metric('budgetWindow', budget.window)}${budget.localLimit ? metric('budgetInputLimit', budget.inputLimit) : ''}</dl>
      ${budget.localLimit ? `<meter aria-label="${E(t('budgetEstimate'))}" min="0" max="${budget.inputLimit}" value="${Math.min(budget.estimatedInput,budget.inputLimit)}"></meter>` : ''}
      <dl class="budget-parts">${metric('budgetDraft', parts.draft)}${metric('budgetInstructions', parts.instructions)}
        ${parts.files ? metric('budgetFiles', parts.files) : ''}${parts.attachments ? metric('budgetAttachments', parts.attachments) : ''}
        ${metric('budgetHistory', parts.history)}${budget.omittedMessages ? metric('budgetKeptHistory', parts.retainedHistory) : ''}</dl>
      ${budget.omittedMessages ? '<p class="budget-status" id="budget-omissions">' + E(omitted(budget)) + '</p>' : ''}${budget.summary ?
        '<details class="context-memory"><summary>' + E(t('memoryExcerpts')) + ' · ≈' + count(budget.summary.tokens) + '</summary>' +
        budget.summary.items.map(item=>'<p><code>'+E(item.kind+' · '+item.source)+'</code></p><pre class="attachment-preview">'+E(item.text)+'</pre>').join('') + '</details>' : ''}${settings(budget.blocker === 'history')}`;
  } catch (error) {
    if (panel.isConnected && modal.open) {
      panel.innerHTML = '<p class="budget-status" role="status">' + E(error instanceof Error ? error.message : t('error')) + '</p>' + settings();
    }
  } finally {
    panel.removeAttribute('aria-busy');
  }
}
