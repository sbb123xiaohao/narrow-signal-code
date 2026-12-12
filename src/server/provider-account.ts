import { Problem, nonempty } from '../shared/contracts.js';
import type { AccountProvider, ProviderAccountReport } from '../shared/provider-account.js';

const endpoints = {
  openai: 'https://api.openai.com/v1/organization/costs',
  anthropic: 'https://api.anthropic.com/v1/organizations/cost_report',
  'openrouter-key': 'https://openrouter.ai/api/v1/key',
  'openrouter-account': 'https://openrouter.ai/api/v1/credits',
} as const;
const day = 86_400_000;
const invalid = () => new Problem(502, 'provider_account_response');

function date(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Problem(400, 'usage_range');
  const ms = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(ms) || ms < 0 || new Date(ms).toISOString().slice(0, 10) !== value) throw new Problem(400, 'usage_range');
  return ms;
}

function amount(value: unknown) {
  const n = typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > 1e12) throw invalid();
  return n;
}
const reported = (value:number) => Number(value.toFixed(8));

async function providerJson(url: URL, headers: Record<string, string>, signal: AbortSignal, upstream: typeof fetch) {
  try {
    const response = await upstream(url, { headers, signal, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Problem(response.status === 401 || response.status === 403 ? 403 : 502,
        response.status === 401 || response.status === 403 ? 'provider_account_auth' : 'provider_account_response');
    }
    const reader = response.body?.getReader();
    if (!reader) throw invalid();
    const chunks: Buffer[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > 1_000_000) throw invalid();
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const result = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw invalid();
    return result;
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem(502, 'provider_account_response');
  }
}

export async function providerAccount(body: Record<string, unknown>, upstream = fetch): Promise<ProviderAccountReport> {
  if (typeof body.provider !== 'string' || !Object.hasOwn(endpoints, body.provider)) throw new Problem(400, 'invalid_input');
  const provider = body.provider as AccountProvider;
  const key = nonempty(body.key, 6000);
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Problem(400, 'invalid_input');
  const url = new URL(endpoints[provider]), checked = Date.now();
  const signal = AbortSignal.timeout(18_000);
  const headers: Record<string, string> = provider === 'anthropic'
    ? { 'x-api-key': key, 'anthropic-version': '2026-10-21' }
    : { Authorization: 'Bearer ' + key };
  if (provider === 'openrouter-key' || provider === 'openrouter-account') {
    const { data } = await providerJson(url, headers, signal, upstream);
    if (!data || typeof data !== 'object') throw invalid();
    const account = provider === 'openrouter-account';
    const limit = account ? amount(data.total_credits) : data.limit === null ? null : amount(data.limit);
    const used = amount(account ? data.total_usage : data.usage);
    const remaining = account ? limit! - used : data.limit_remaining === null ? null : amount(data.limit_remaining);
    return { provider, checked, balance: { limit, used, remaining:remaining===null?null:reported(remaining), currency: 'USD' } };
  }

  const from = date(body.from), to = date(body.to) + day;
  if (from >= to || to - from > 93 * day || to > Math.floor(checked / day) * day + day) throw new Problem(400, 'usage_range');
  const openai = provider === 'openai';
  url.search = new URLSearchParams(openai
    ? { start_time: String(from / 1_000), end_time: String(to / 1_000), limit: '31' }
    : { starting_at: new Date(from).toISOString(), ending_at: new Date(to).toISOString(), limit: '31' }).toString();
  const daily = new Map<string, { date: string; currency: string; amount: number }>();
  const totals = new Map<string, number>();
  const pages = new Set<string>();
  for (;;) {
    const page = await providerJson(url, headers, signal, upstream);
    if (!Array.isArray(page.data) || typeof page.has_more !== 'boolean') throw invalid();
    for (const bucket of page.data) {
      const when = openai ? Number(bucket?.start_time) * 1_000 : Date.parse(bucket?.starting_at);
      if (!Number.isFinite(when) || when < from || when >= to || !Array.isArray(bucket?.results)) throw invalid();
      const label = new Date(when).toISOString().slice(0, 10);
      for (const item of bucket.results) {
        const currency = (openai ? item?.amount?.currency : item?.currency)?.toUpperCase?.();
        if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) throw invalid();
        const cost = openai ? amount(item?.amount?.value) : amount(item?.amount) / 100;
        const id = label + currency;
        const subtotal = daily.get(id)?.amount ?? 0;
        daily.set(id, { date: label, currency, amount: subtotal + cost });
        totals.set(currency, (totals.get(currency) ?? 0) + cost);
      }
    }
    if (!page.has_more) break;
    const next = page.next_page;
    if (typeof next !== 'string' || !next || next.length > 512 || pages.has(next) || pages.size >= 15) throw invalid();
    pages.add(next);
    url.searchParams.set('page', next);
  }
  return {
    provider, checked, range: { from: String(body.from), to: String(body.to) },
    days: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date) || a.currency.localeCompare(b.currency))
      .map(row => ({...row,amount:reported(row.amount)})),
    totals: [...totals].map(([currency, amount]) => ({ currency, amount:reported(amount) })),
  };
}
