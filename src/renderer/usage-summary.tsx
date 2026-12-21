import { Show, createMemo, createSignal } from 'solid-js';
import { BarChart3, ChevronDown } from 'lucide-solid';
import type { ChatMessage, Core, TokenUsage, UsageScope, UsageTotals } from '../shared/contracts.js';
import { t } from '../web/i18n.js';
import { cacheHitRate } from '../shared/cache-usage.js';

export function UsageSummary(props: {
  core: Core;
  locale: string;
  messages: ChatMessage[];
  project?: UsageTotals;
  total?: UsageTotals;
  live?: TokenUsage;
  busy: boolean;
  disabled?: boolean;
}) {
  const [scopes, setScopes] = createSignal<Record<Core, UsageScope>>({ daily: 'session', work: 'session' });
  const label = (key: string) => { props.locale; return t(key); };
  const count = (value: number) => new Intl.NumberFormat(props.locale).format(value);
  const selectedScope = () => scopes()[props.core];
  const setScope = (scope: UsageScope) => setScopes(previous => ({ ...previous, [props.core]: scope }));
  const session = createMemo<UsageTotals>(() => {
    const replies = props.messages.filter(message => message.role === 'assistant');
    return {
      input: replies.reduce((sum, message) => sum + (message.input ?? 0), 0),
      output: replies.reduce((sum, message) => sum + (message.output ?? 0), 0),
      cost: replies.reduce((sum, message) => sum + (message.cost ?? 0), 0),
      turns: replies.length,
      measured: replies.filter(message => message.input !== null).length,
      outputMeasured: replies.filter(message => message.output !== null).length,
      priced: replies.filter(message => message.cost !== null).length,
      ...(replies.some(message => message.cache) ? {cache: {
        read: replies.reduce((sum, message) => sum + (message.cache?.read ?? 0), 0),
        write: replies.reduce((sum, message) => sum + (message.cache?.write ?? 0), 0),
        input: replies.reduce((sum, message) => sum + (message.cache ? message.input ?? 0 : 0), 0),
        turns: replies.filter(message => message.cache).length,
      }} : {}),
    };
  });
  const totals = () => (selectedScope() === 'core' ? props.total : selectedScope() === 'project' ? props.project : session()) ?? session();
  const measured = (amount: number, available: number) => !totals().turns || available ? count(amount) : '—';
  const cost = () => totals().turns && !totals().priced ? '—' : new Intl.NumberFormat(props.locale, {
    style: 'currency', currency: 'USD', currencyDisplay: 'code', maximumFractionDigits: 8,
  }).format(totals().cost);

  return <details class="usage-summary">
    <summary><BarChart3 size={15} aria-hidden="true" /><span>{label('usage')}</span><ChevronDown size={14} aria-hidden="true" /></summary>
    <div class="usage-summary-body">
      <select class="usage-scope" aria-label={label('reportScope')} disabled={props.disabled} onChange={event => setScope(event.currentTarget.value as UsageScope)}>
        <option value="session" selected={selectedScope() === 'session'}>{label('thisSession')}</option>
        <Show when={props.core === 'work'}><option value="project" selected={selectedScope() === 'project'}>{label('allProject')}</option></Show>
        <option value="core" selected={selectedScope() === 'core'}>{label(props.core === 'daily' ? 'allDaily' : 'allWorkProjects')}</option>
      </select>
      <dl class="usage-summary-grid">
        <div><dt>{label('input')}</dt><dd data-usage="input">{measured(totals().input, totals().measured)}</dd></div>
        <div><dt>{label('output')}</dt><dd data-usage="output">{measured(totals().output, totals().outputMeasured)}</dd></div>
        <div><dt>{label('reportEstimatedCost')}</dt><dd data-usage="cost">{cost()}</dd></div>
        <div><dt>{label('reportTurns')}</dt><dd data-usage="turns">{count(totals().turns)}</dd></div>
        <Show when={totals().cache}>{cache => <>
          <div><dt>{label('cacheRead')}</dt><dd>{count(cache().read)}</dd></div>
          <div><dt>{label('cacheWrite')}</dt><dd>{count(cache().write)}</dd></div>
          <Show when={cache().input>0}>
            <div class="usage-cache-rate" style={{'--hit':100*cache().read/cache().input+'%'}}>
              <dt>{label('cacheHitRate')}</dt>
              <dd data-usage="cache-hit" title={count(cache().read)+' / '+count(cache().input)}>
                {cacheHitRate(cache().read,cache().input,props.locale)}
              </dd>
            </div>
            <Show when={cache().read===0}>
              <div class="usage-cache-note"><dt>{label('cacheNoHit')}</dt><dd>{count(cache().read)} / {count(cache().input)}</dd></div>
            </Show>
          </Show>
        </>}</Show>
      </dl>
      <Show when={props.busy}><div class="usage-summary-live" role="status"><span>{label('liveUsage')}</span><b>{props.live ? (props.live.input === null ? '—' : count(props.live.input)) + ' / ' + (props.live.output === null ? '—' : count(props.live.output)) : '— / —'}</b></div></Show>
      <div class="usage-summary-actions"><button class="subtle-link" disabled={props.disabled} data-act="context-budget">{label('contextBudget')}</button><button class="subtle-link" disabled={props.disabled} data-act="usage-report">{label('reportUsage')}</button></div>
    </div>
  </details>;
}
