import type { ProviderAccountReport } from '../shared/provider-account.js';
import { lang, t } from './i18n.js';
import { E, api, dialog, downloadBlob, titlebar } from './ui.js';

function money(amount: number | null, currency = 'USD') {
  return amount === null ? t('providerNotSet') : new Intl.NumberFormat(lang(), {
    style:'currency', currency, currencyDisplay:'code', maximumFractionDigits:8,
  }).format(amount);
}

export function showProviderAccount() {
  dialog(titlebar(t('providerAccount')) + `<p class="hint">${E(t('providerCredentialHelp'))}</p>
    <form id="provider-account">
      <label class="field"><span>${E(t('providerAccountSource'))}</span><select name="provider">
        <option value="openai">OpenAI — ${E(t('providerOrg'))}</option>
        <option value="anthropic">Anthropic — ${E(t('providerOrg'))}</option>
        <option value="openrouter-key">OpenRouter — ${E(t('providerKey'))}</option>
        <option value="openrouter-account">OpenRouter — ${E(t('providerCredits'))}</option>
      </select></label>
      <label class="field"><span id="provider-key-label">${E(t('providerAdminKey'))}</span><input name="key" type="password" autocomplete="off" maxlength="6000" required></label>
      <div class="fieldgrid" id="provider-range">
        <label class="field"><span>${E(t('reportFrom'))} (UTC)</span><input name="from" type="date" required></label>
        <label class="field"><span>${E(t('reportTo'))} (UTC)</span><input name="to" type="date" required></label>
      </div>
      <div class="dialogactions"><button class="btn primary" type="submit">${E(t('reportShow'))}</button></div>
    </form><div id="provider-account-result"></div>`, true);
  const form = document.querySelector<HTMLFormElement>('#provider-account')!;
  const panel = document.querySelector<HTMLElement>('#provider-account-result')!;
  const source = form.querySelector<HTMLSelectElement>('select')!;
  const key = form.querySelector<HTMLInputElement>('input[name=key]')!;
  const range = form.querySelector<HTMLElement>('#provider-range')!;
  const dates = Array.from(range.querySelectorAll<HTMLInputElement>('input'));
  const now = Date.now();
  dates[0].value = new Date(now - 7 * 86_400_000).toISOString().slice(0,10);
  dates[1].value = new Date(now - 86_400_000).toISOString().slice(0,10);
  let ticket = 0;
  const submit = form.querySelector<HTMLButtonElement>('button')!;
  source.addEventListener('change', () => {
    ticket++;
    submit.disabled = false;
    panel.replaceChildren();
    key.value = '';
    range.hidden = source.value.startsWith('openrouter-');
    dates.forEach(input => { input.disabled = range.hidden; });
    form.querySelector('#provider-key-label')!.textContent = t(source.value==='openrouter-key'?'providerKey':
      source.value==='openrouter-account'?'providerManagementKey':'providerAdminKey');
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const id = ++ticket;
    const query = Object.fromEntries(new FormData(form));
    key.value = '';
    submit.disabled = true;
    panel.innerHTML = `<p role="status" class="hint">${E(t('reportLoading'))}</p>`;
    try {
      const result = await api<ProviderAccountReport>('provider/account', query);
      if (id !== ticket || !panel.isConnected) return;
      const metrics = result.balance ? [
        [t(result.provider==='openrouter-key'?'providerKeyLimit':'providerCredits'),money(result.balance.limit)],
        [t('providerSpent'),money(result.balance.used)],
        [t('providerRemaining'),money(result.balance.remaining)],
      ] : (result.totals ?? []).map(row => [t('providerOrg'),money(row.amount,row.currency)]);
      if (result.localEstimate) metrics.push([t('providerLocalEstimate'),
        result.localEstimate.priced ? money(result.localEstimate.cost) : '—']);
      panel.innerHTML = `<dl class="budget-totals">${metrics.map(([name,value])=>
        `<div><dt>${E(name)}</dt><dd>${E(value)}</dd></div>`).join('')}</dl>
        ${result.range?`<p class="hint">${E(t('providerOrgHelp'))}</p>`:''}
        ${result.days?.length?`<div class="usage-table"><table><thead><tr>
          <th scope="col">${E(t('reportDate'))} (UTC)</th><th scope="col">${E(t('providerSpent'))}</th></tr></thead><tbody>
          ${result.days.map(row=>`<tr><th scope="row">${E(row.date)}</th><td>${E(money(row.amount,row.currency))}</td></tr>`).join('')}
        </tbody></table></div><div id="provider-invoice" class="fieldgrid">
          <label class="field"><span>${E(t('providerInvoice'))}</span><input inputmode="decimal" type="number" step="any"></label>
          <label class="field"><span>${E(t('providerCurrency'))}</span><select>${result.totals!.map(row=>
            `<option>${E(row.currency)}</option>`).join('')}</select></label>
        </div><p id="provider-difference" role="status"></p>
        <div class="dialogactions"><button type="button" class="btn" id="provider-export">${E(t('reportExport'))}</button></div>`:
          result.range?`<p role="status" class="hint">${E(t('reportEmpty'))}</p>`:''}`;
      const invoice = panel.querySelector<HTMLElement>('#provider-invoice');
      if (!invoice) return;
      const invoiceValue = invoice.querySelector('input')!, currency = invoice.querySelector('select')!;
      invoice.addEventListener('input', () => {
        const total = result.totals!.find(row => row.currency===currency.value);
        panel.querySelector('#provider-difference')!.textContent = total && invoiceValue.value && invoiceValue.validity.valid
          ? t('providerDifference') + ' · ' + money(invoiceValue.valueAsNumber - total.amount,total.currency) : '';
      });
      panel.querySelector('#provider-export')!.addEventListener('click', () => {
        const csv = ['provider,day_utc,currency,account_cost',...result.days!.map(row =>
          [result.provider,row.date,row.currency,row.amount.toFixed(8)].join(','))].join('\r\n') + '\r\n';
        downloadBlob(new Blob([csv],{type:'text/csv;charset=utf-8'}),`nuvora-provider-${result.range!.from}.csv`);
      });
    } catch (error) {
      if (id===ticket && panel.isConnected) panel.innerHTML =
        `<p class="formerror" role="alert">${E(error instanceof Error?error.message:t('error'))}</p>`;
    } finally {
      if (id===ticket) submit.disabled = false;
    }
  });
}
