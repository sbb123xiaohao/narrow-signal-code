import type { ChatMessage } from '../shared/contracts.js';
import { lang, t } from '../web/i18n.js';
import { E, count } from '../web/ui.js';
import { contextUsageLabel } from '../web/context-budget.js';
import { cacheHitRate } from '../shared/cache-usage.js';
export function messageMetrics(message: ChatMessage) {
  if (message.role!=='assistant') return '';
  const rate=message.cache && cacheHitRate(message.cache.read,message.input,lang());
  const detail=message.cache && message.input ? count(message.cache.read)+' / '+count(message.input)+
    (message.cache.read===0?' · '+t('cacheNoHit'):'') : '';
  const USD = new Intl.NumberFormat(lang(),{style:'currency',currency:'USD',currencyDisplay:'code',maximumFractionDigits:8});
  const metric = (label: string, amount: number|null)=>`<span>${E(t(label))} <b>${amount===null?'—':count(amount)}</b></span>`;
  const time = message.duration==null ? '' : Intl.NumberFormat(lang(),{
    style:'unit', unit:message.duration<1000?'millisecond':'second', maximumFractionDigits:1,
  }).format(message.duration<1000?message.duration:message.duration/1000);
  return `<footer class="turn-usage" aria-label="${E(t('turnUsage'))}">
    ${message.model?'<code class="turn-model">'+E(message.model)+'</code>':''}
    <span class="turn-tokens">Tokens ${metric('input',message.input)} ${metric('output',message.output)}</span>
    ${message.cache?metric('cacheRead',message.cache.read)+metric('cacheWrite',message.cache.write):''}
    ${rate?' <span data-cache-hit title="${E(detail)}">'+E(t('cacheHitRate'))+' <b>'+E(rate)+'</b></span>':''}
    <span>${E(t('cost'))} <b>${message.cost===null?'—':E(USD.format(message.cost))}</b></span>
    ${time?'<span>'+E(t('elapsed'))+' <b>'+E(time)+'</b></span>':''}${message.contextUsage?contextUsageLabel(message.contextUsage):''}</footer>`;
}
