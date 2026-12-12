import type { ChatMessage } from '../shared/contracts.js';
import { lang, t } from '../web/i18n.js';
import { E, count } from '../web/ui.js';
import { contextUsageLabel } from '../web/context-budget.js';
export function messageMetrics(message: ChatMessage) {
  if (message.role!=='assistant') return '';
  const USD = new Intl.NumberFormat(lang(),{style:'currency',currency:'USD',currencyDisplay:'code',maximumFractionDigits:8});
  const metric = (label: string, amount: number|null)=>`<span>${E(t(label))} <b>${amount===null?'—':count(amount)}</b></span>`;
  const time = message.duration==null ? '' : Intl.NumberFormat(lang(),{
    style:'unit', unit:message.duration<1000?'millisecond':'second', maximumFractionDigits:1,
  }).format(message.duration<1000?message.duration:message.duration/1000);
  return `<footer class="turn-usage" aria-label="${E(t('turnUsage'))}">
    ${message.model?'<code class="turn-model">'+E(message.model)+'</code>':''}
    <span class="turn-tokens">Tokens ${metric('input',message.input)} ${metric('output',message.output)}</span>
    ${message.cache?metric('cacheRead',message.cache.read)+metric('cacheWrite',message.cache.write):''}
    <span>${E(t('cost'))} <b>${message.cost===null?'—':E(USD.format(message.cost))}</b></span>
    ${time?'<span>'+E(t('elapsed'))+' <b>'+E(time)+'</b></span>':''}${message.contextUsage?contextUsageLabel(message.contextUsage):''}</footer>`;
}
