import { Problem, nonempty } from '../shared/contracts.js';
import type { UsageReport, UsageTotals } from '../shared/contracts.js';
import type { Store } from './store.js';

type Measurement = { created: number; model: string | null; input: number | null; output: number | null; cost: number | null; cache_read:number|null;cache_write:number|null };
const maxRange = 367 * 86_400_000;
const empty = (): UsageTotals => ({ input: 0, output: 0, cost: 0, turns: 0, measured: 0, outputMeasured: 0, priced: 0 });

function add(total: UsageTotals, row: Measurement) {
  total.turns++;
  if (row.input !== null) { total.input += row.input; total.measured++; }
  if (row.output !== null) { total.output += row.output; total.outputMeasured++; }
  if (row.cost !== null) { total.cost += row.cost; total.priced++; }
  if(row.cache_read!==null&&row.input!==null){
    const cache=total.cache??={read:0,write:0,input:0,turns:0};
    cache.read+=row.cache_read;cache.write+=row.cache_write??0;cache.input+=row.input;cache.turns++;
  }
}

function breakdown<Key>(items: Map<Key, UsageTotals>, key: Key, row: Measurement) {
  let total = items.get(key);
  if (!total) items.set(key, total = empty());
  add(total, row);
}

export function usageReport(store: Store, project: string, params: URLSearchParams): UsageReport {
  const scope = params.get('scope');
  if (scope !== 'session' && scope !== 'project' && scope !== 'core') throw new Problem(400, 'invalid_input');
  const fromRaw = params.get('from'), toRaw = params.get('to');
  const from = Number(fromRaw), to = Number(toRaw);
  if (!fromRaw || !toRaw || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
      from < 0 || to > 8.64e15 || from >= to || to - from > maxRange) throw new Problem(400, 'usage_range');
  const timezone = nonempty(params.get('timezone'), 100, 'usage_range');
  let calendar: Intl.DateTimeFormat;
  try { calendar = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }); }
  catch { throw new Problem(400, 'usage_range'); }

  const filter = scope === 'session' ? 'AND m.session=?' : scope === 'project' ? 'AND s.project=?' : '';
  const args = scope === 'session' ? [store.getSession(project, nonempty(params.get('session'), 80)).id]
    : scope === 'project' ? [project] : [];
  const rows = store.db.prepare(`
    SELECT min(m.created) AS created,max(nullif(m.model,'')) AS model,
      max(m.input) AS input,max(m.output) AS output,max(m.cost) AS cost,
      max(m.cache_read) AS cache_read,max(m.cache_write) AS cache_write
    FROM messages m JOIN sessions s ON s.id=m.session
    WHERE m.role='assistant' ${filter}
    GROUP BY coalesce(nullif(m.origin,''),m.id)
    HAVING min(m.created)>=? AND min(m.created)<?
    ORDER BY min(m.created)`).iterate(...args, from, to) as unknown as Iterable<Measurement>;
  const totals = empty();
  const days = new Map<string, UsageTotals>();
  const models = new Map<string | null, UsageTotals>();
  for (const row of rows) {
    add(totals, row);
    breakdown(days, calendar.format(row.created), row);
    breakdown(models, row.model, row);
  }
  return {
    scope, from, to, timezone, totals,
    days: [...days].map(([day, totals]) => ({ day, totals })),
    models: [...models].map(([model, totals]) => ({ model, totals })).sort((a, b) =>
      b.totals.turns - a.totals.turns || (a.model ?? '').localeCompare(b.model ?? '')),
  };
}
