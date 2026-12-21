import type { UsageReport, UsageTotals } from '../shared/contracts.js';
import { usageCsv } from '../shared/usage-csv.js';
import { cacheHitRate } from '../shared/cache-usage.js';
import { lang, t } from './i18n.js';
import { E, api, count, daily, dialog, downloadBlob, modal, opts, titlebar } from './ui.js';
import { getView } from './state.js';

function localDay(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function table(title: string, label: string, entries: [string, UsageTotals][], money: Intl.NumberFormat) {
  const costs = (row: UsageTotals) => row.priced ? money.format(row.cost) : '—';
  const cache=entries.some(([,row])=>row.cache);
  return `<section class="usage-report-section"><h3>${E(t(title))}</h3><div class="usage-table" tabindex="0" role="region" aria-label="${E(t(title))}">
    <table><thead><tr>${[label,'reportTurns','input','output','reportEstimatedCost',...(cache?['cacheRead','cacheWrite','cacheHitRate']:[])].map(key=>'<th scope="col">'+E(t(key))+'</th>').join('')}</tr></thead>
    <tbody>${entries.map(([name, row])=>`<tr><th scope="row">${E(name)}</th><td>${count(row.turns)}</td>
      <td>${row.measured ? count(row.input) : '—'}</td><td>${row.outputMeasured ? count(row.output) : '—'}</td><td>${E(costs(row))}</td>
      ${cache?`<td>${row.cache?count(row.cache.read):'—'}</td><td>${row.cache?count(row.cache.write):'—'}</td>
        <td>${row.cache?.input?E(cacheHitRate(row.cache.read,row.cache.input,lang())):'—'}</td>`:''}</tr>`).join('')}</tbody></table></div></section>`;
}

function reportView(report: UsageReport) {
  const totals = report.totals;
  if (!totals.turns) return '<p role="status" class="hint">' + E(t('reportEmpty')) + '</p>';
  const money = new Intl.NumberFormat(lang(), { style: 'currency', currency: 'USD', currencyDisplay: 'code', maximumFractionDigits: 8 });
  const chips = [
    ['reportTurns', count(totals.turns)],
    ['input', totals.measured ? count(totals.input) : '—'],
    ['output', totals.outputMeasured ? count(totals.output) : '—'],
    ['reportEstimatedCost', totals.priced ? money.format(totals.cost) : '—'],
  ];
  if(totals.cache?.input)chips.push(['cacheHitRate',cacheHitRate(totals.cache.read,totals.cache.input,lang())]);
  return `<dl class="budget-totals">${chips.map(([label,value])=>`<div><dt>${E(t(label))}</dt><dd>${E(value)}</dd></div>`).join('')}</dl>
    <p class="hint">${E(t('reportPriceCoverage'))} · ${count(totals.priced)} / ${count(totals.turns)}</p>
    ${totals.cache?.input?`<p class="hint" data-cache-coverage>${E(t('cacheCoverage'))} · ${count(totals.cache.turns)} / ${count(totals.turns)} · ${count(totals.cache.read)} / ${count(totals.cache.input)} Tokens${totals.cache.read===0?' · '+E(t('cacheNoHit')):''}</p>`:''}
    ${table('reportByDay', 'reportDate', report.days.map(row=>[row.day,row.totals]), money)}
    ${table('reportByModel', 'model', report.models.map(row=>[row.model || t('reportUnknownModel'),row.totals]), money)}`;
}

export async function showUsageReport() {
  const session = getView().session.id;
  const scope = 'session';
  const scopes = [['session',t('thisSession')], ...(daily ? [] : [['project',t('allProject')]]),
    ['core',t(daily ? 'allDaily' : 'allWorkProjects')]];
  const days = new Intl.NumberFormat(lang(), { style: 'unit', unit: 'day', unitDisplay: 'short' });
  dialog(titlebar(t('reportUsage')) + `<form id="usage-report-filters">
    <label class="field"><span>${E(t('reportScope'))}</span><select name="scope">${opts(scopes,scope)}</select></label>
    <div class="fieldgrid"><label class="field"><span>${E(t('reportFrom'))}</span><input name="from" type="date" required></label>
    <label class="field"><span>${E(t('reportTo'))}</span><input name="to" type="date" required></label></div>
    <div class="actions report-filters">${[7,30,90].map(period=>`<button type="button" class="btn" data-usage-days="${period}">${E(days.format(period))}</button>`).join('')}
    <button class="btn primary" type="submit">${E(t('reportShow'))}</button></div></form>
    <div id="usage-report-result"></div><div class="dialogactions"><button class="btn" type="button" id="usage-export" disabled>${E(t('reportExport'))}</button></div>`, true);
  const form = document.querySelector<HTMLFormElement>('#usage-report-filters')!;
  const panel = document.getElementById('usage-report-result')!;
  const exportButton = document.querySelector<HTMLButtonElement>('#usage-export')!;
  const fromField = form.elements.namedItem('from') as HTMLInputElement;
  const toField = form.elements.namedItem('to') as HTMLInputElement;
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const preset = (days: number) => {
    const today = new Date();
    toField.value = localDay(today);
    today.setDate(today.getDate() - days + 1);
    fromField.value = localDay(today);
  };
  let current: UsageReport | undefined;
  let sequence = 0;
  const clearReport = () => {
    sequence++;
    current = undefined;
    exportButton.disabled = true;
    panel.replaceChildren();
  };
  async function load() {
    clearReport();
    const request = sequence;
    panel.innerHTML = '<p role="status" class="hint">' + E(t('reportLoading')) + '</p>';
    const first = new Date(fromField.value + 'T00:00:00');
    const last = new Date(toField.value + 'T00:00:00');
    last.setDate(last.getDate() + 1);
    const query = new URLSearchParams({ timezone, session, scope: String(new FormData(form).get('scope')),
      from: String(first.getTime()), to: String(last.getTime()) });
    try {
      const report = await api<UsageReport>('usage/report?' + query);
      if (request !== sequence || !panel.isConnected || !modal.open) return;
      current = report;
      panel.innerHTML = reportView(report);
      exportButton.disabled = !report.totals.turns;
    } catch (error) {
      if (request !== sequence || !panel.isConnected || !modal.open) return;
      panel.innerHTML = '<p class="formerror" role="alert">' + E(error instanceof Error ? error.message : t('error')) + '</p>';
    }
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    void load();
  });
  form.addEventListener('input', clearReport);
  form.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-usage-days]');
    if (!button) return;
    preset(Number(button.dataset.usageDays));
    void load();
  });
  exportButton.addEventListener('click', () => {
    if (!current) return;
    const day = localDay(new Date(current.from));
    downloadBlob(new Blob([usageCsv(current)], { type: 'text/csv;charset=utf-8' }), 'nuvora-usage-' + day + '.csv');
  });
  preset(7);
  await load();
}
