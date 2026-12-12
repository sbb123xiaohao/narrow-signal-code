import type { UsageReport, UsageTotals } from './contracts.js';

function field(value: string | number | null) {
  if (typeof value !== 'string') return value ?? '';
  const safe = /^[\s\uFEFF]*[=+@-]/u.test(value) || /^[\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function usageCsv(report: UsageReport) {
  const cache=Boolean(report.totals.cache);
  const lines = ['group,label,turns,input_tokens,output_tokens,estimated_cost_usd,input_measured,output_measured,priced,timezone,from_utc,to_utc'+
    (cache?',cache_read_tokens,cache_write_tokens,cache_observed_input_tokens,cache_observed_turns':'')];
  const range = [report.timezone, new Date(report.from).toISOString(), new Date(report.to).toISOString()];
  function row(group: string, label: string | null, m: UsageTotals) {
    lines.push([group, label, m.turns, m.measured ? m.input : null, m.outputMeasured ? m.output : null,
      m.priced ? m.cost.toFixed(8) : null, m.measured, m.outputMeasured, m.priced, ...range,
      ...(cache?[m.cache?.read??null,m.cache?.write??null,m.cache?.input??null,m.cache?.turns??0]:[])].map(field).join(','));
  }
  row('total', report.scope, report.totals);
  for (const day of report.days) row('day', day.day, day.totals);
  for (const model of report.models) row('model', model.model, model.totals);
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
