import type { TokenUsage } from '../shared/contracts.js';
import { readCache } from '../shared/cache-usage.js';
import type { Json } from './provider-response.js';

export function tokens(n: unknown) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export function reportsTokens(usage?:Json) {
  return Boolean(usage && [usage.total_tokens,usage.prompt_tokens,usage.completion_tokens,usage.input_tokens,usage.output_tokens,
    usage.cache_read_input_tokens,usage.cache_creation_input_tokens,usage.prompt_cache_hit_tokens,usage.prompt_cache_miss_tokens,
    usage.input_tokens_details?.cached_tokens,usage.prompt_tokens_details?.cached_tokens,
    usage.input_tokens_details?.cache_write_tokens,usage.prompt_tokens_details?.cache_write_tokens,
    usage.cache_creation?.ephemeral_5m_input_tokens,usage.cache_creation?.ephemeral_1h_input_tokens].some(value=>tokens(value)));
}

// Providers send cumulative counters. Merge partial updates, never sum frames.
// Anthropic reports ordinary input separately. Chat and Responses include cache
// reads in total input. Do not estimate cache usage from prompt length.
export function usageTracker(protocol:'anthropic'|'openai'|'adapter', onUsage:(value:TokenUsage)=>void, started:()=>void) {
  let total:TokenUsage = {input:null,output:null};
  let prompt:number|null=null, read:number|null=null, write:number|null=null, miss:number|null=null;
  let hit:number|null=null, nestedRead:number|null=null;
  let fiveMinutes:number|null=null, hour:number|null=null, aggregate:number|null=null;
  let adapterCache:{read?:unknown;write:unknown}={write:0};
  return (usage?:Json):TokenUsage => {
    if (!usage) return total;
    let input:number|null, output:number|null;
    if (protocol==='adapter') {
      input=tokens(usage.input)??total.input;
      output=tokens(usage.output)??total.output;
      // Gateway counters can arrive on separate frames. Keep absent
      // fields, but let an explicit invalid value invalidate older data.
      const next=usage.cache;
      if (next!==undefined) {
        if (!next || typeof next!=='object' || Array.isArray(next)) adapterCache={write:0};
        else {
          if (Object.hasOwn(next,'read')) adapterCache.read=next.read;
          if (Object.hasOwn(next,'write')) adapterCache.write=next.write;
          if (tokens(next.read) || tokens(next.write)) started();
        }
      }
    } else if (protocol==='anthropic') {
      prompt=tokens(usage.input_tokens)??prompt;
      read=tokens(usage.cache_read_input_tokens)??read;
      aggregate=tokens(usage.cache_creation_input_tokens)??aggregate;
      fiveMinutes=tokens(usage.cache_creation?.ephemeral_5m_input_tokens)??fiveMinutes;
      hour=tokens(usage.cache_creation?.ephemeral_1h_input_tokens)??hour;
      write=aggregate??(fiveMinutes!==null||hour!==null ? tokens((fiveMinutes??0)+(hour??0)) : null);
      input=prompt===null ? null : tokens(prompt+(read??0)+(write??0));
      output=tokens(usage.output_tokens)??total.output;
    } else {
      prompt=tokens(usage.prompt_tokens)??tokens(usage.input_tokens)??prompt;
      // A gateway may emit a placeholder cached_tokens alongside the
      // provider's own split. Keep them independent across cumulative frames.
      nestedRead=tokens(usage.prompt_tokens_details?.cached_tokens)??tokens(usage.input_tokens_details?.cached_tokens)??nestedRead;
      hit=tokens(usage.prompt_cache_hit_tokens)??hit;
      write=tokens(usage.prompt_tokens_details?.cache_write_tokens)??tokens(usage.input_tokens_details?.cache_write_tokens)??write;
      miss=tokens(usage.prompt_cache_miss_tokens)??miss;
      // Prefer the explicit split only when it accounts for the input.
      // Two conflicting read counts without a split are not a measurement.
      read=hit!==null && nestedRead!==null && hit!==nestedRead && miss===null ? null : hit??nestedRead;
      input=prompt??(miss!==null && read!==null ? tokens(read+miss) : null);
      output=tokens(usage.completion_tokens)??tokens(usage.output_tokens)??total.output;
    }
    // A billed partial frame may arrive before the total is known.
    if (input || output || read || write || miss || reportsTokens(usage)) started();
    // A write counter alone tells us nothing about reads. Likewise, do not
    // publish a percentage when the hit/miss split contradicts total input.
    const known=read!==null && (miss===null || read+miss===input);
    const cache=readCache(protocol==='adapter' ? adapterCache :
      known ? {read,write:write??0} : undefined, input);
    if (input!==total.input || output!==total.output || cache?.read!==total.cache?.read || cache?.write!==total.cache?.write) {
      total={input,output,...(cache?{cache}:{})};
      onUsage(total);
    }
    return total;
  };
}
