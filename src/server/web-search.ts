import { createHash, randomUUID } from 'node:crypto';
import { callHostedTool } from './mcp-runtime.js';
import type { Core, TokenUsage } from '../shared/contracts.js';
import { resultUrl, searchServices, webSearchToolId, type SearchChoice, type SearchResult, type SearchService, type SearchSettings } from '../shared/web-search.js';
import type { ChatGptPlan } from './chatgpt-plan.js';
import { saveWithVault, type ModelVault } from './model-vault.js';
import { modelFetch } from './model-transport.js';
import { searchWithChatGpt } from './providers.js';
import type { Json } from './provider-response.js';
import type { Store } from './store.js';
import { Problem } from '../shared/contracts.js';
import type { InstalledPlugin, PluginArguments } from '../shared/plugins.js';
import { redactSensitiveText } from '../shared/permissions.js';

export const webSearchTool: InstalledPlugin = {
  enabled: true,
  revision: 'builtin-web-search-2',
  manifest: {
    format: 'nuvora-plugin-v1', id: webSearchToolId, name: 'Web search', version: '1.0.0',
    description: 'Search the public web using a short, public query.',
    modes: ['chat', 'plan', 'build'],
    tools: [{
      id: 'search',
      description: 'Find current information on public web pages when needed. Cite the returned sources. Send only a short public search query. Keep project contents, attachments and credentials out of the query.',
      parameters: {query: { type: 'string', description: 'Public search terms', required: true }},
      files: 'none', code: '',
    }],
  },
};

const searchUrl = 'https://api.search.brave.com/res/v1/web/search';
const responseLimit = 256 * 1024;

export function publicSearchQuery(args: PluginArguments) {
  if (Object.keys(args).length !== 1 || typeof args.query !== 'string') return;
  const query = args.query.trim();
  if (!query || Array.from(query).length > 200 || /[\u0000-\u001f\u007f]/.test(query) ||
      redactSensitiveText(query) !== query) return;
  return query;
}

const exaEndpoint = 'https://mcp.exa.ai/mcp';
const vaultKey = 'search:brave';
const settingsKey = 'webSearch';
type Preference = {choice: SearchChoice; revision: string};
export type SearchBinding = {service: SearchService; revision: string; account?: string; model?: string};

function sources() {
  const entries = new Map<string, SearchResult>();
  const plain = (value: unknown, max: number) => typeof value === 'string'
    ? value.replace(/<\/?(?:strong|em|b)>/gi, '').replace(/\s+/g, ' ').trim().slice(0, max) : '';
  function add(href: unknown, title: unknown, snippet?: unknown) {
    const url = resultUrl(href);
    if (!url || entries.size >= 5 || entries.has(url.href)) return;
    const label = plain(title,220);
    entries.set(url.href, {title:label && label !== 'N/A' ? label : url.hostname, url:url.href, snippet:plain(snippet,650)});
  }
  return {add, results: () => [...entries.values()]};
}

async function boundedFetch(url: string, init: RequestInit) {
  const response = await modelFetch(url, {...init, redirect:'error', credentials:'omit', cache:'no-store'});
  if (!response.ok) {
    await response.body?.cancel().catch(()=>{});
    if (response.status === 429) throw new Problem(429,'web_search_limit');
    if (url === searchUrl && [401,403].includes(response.status)) throw new Problem(401,'web_search_key');
    throw new Problem(502,'web_search_failed');
  }
  if (!response.body) return response;
  let bytes = 0;
  return new Response(response.body.pipeThrough(new TransformStream({
    transform(chunk,controller) {
      bytes += chunk.byteLength;
      if (bytes > responseLimit) throw new Problem(502,'web_search_failed');
      controller.enqueue(chunk);
    },
  })), {headers:response.headers,status:response.status});
}

async function brave(query: string, key: string, signal: AbortSignal) {
  const response = await boundedFetch(searchUrl, {
    method:'POST', signal, headers:{Accept:'application/json', 'Content-Type':'application/json', 'X-Subscription-Token':key},
    body:JSON.stringify({q:query, count:5, result_filter:['web'], text_decorations:false}),
  });
  const data = await response.json();
  if (data?.type !== 'search' || (data.web && !Array.isArray(data.web.results))) throw new Problem(502,'web_search_failed');
  const rows = sources();
  for (const row of data.web?.results ?? []) rows.add(row?.url,row?.title,row?.description);
  return {results:rows.results()};
}

async function exa(query: string, signal: AbortSignal) {
  const reply = await callHostedTool(exaEndpoint,'web_search_exa',{
    query, numResults:5, objective:'Find reliable public sources that answer this search query.',
  },signal,boundedFetch);
  if (reply.isError) throw new Problem(502,'web_search_failed');
  const rows = sources();
  for (const item of reply.content) {
    if (item.type !== 'text') continue;
    for (const part of item.text.split(/^Title:\s*/m).slice(1)) {
      const lines = part.split(/\r?\n/);
      const url = lines.find(line => line.startsWith('URL:'))?.slice(4).trim();
      const start = lines.findIndex(line => /^(Highlights|Text|Content):/.test(line));
      rows.add(url,lines[0],start < 0 ? '' : lines.slice(start).join('\n').replace(/^\w+:\s*/,''));
    }
  }
  const results = rows.results();
  if (!results.length) throw new Problem(502,'web_search_no_sources');
  return {results};
}

function citedResults({text, output}: {text:string; output:Json[]}) {
  const rows = sources();
  for (const item of output) {
    if (item?.type !== 'message' || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (!Array.isArray(part?.annotations)) continue;
      for (const note of part.annotations) if (note?.type === 'url_citation') rows.add(note.url,note.title);
    }
  }
  for (const item of output) {
    if (item?.type !== 'web_search_call' || !Array.isArray(item.action?.sources)) continue;
    for (const source of item.action.sources) rows.add(source?.url,source?.title);
  }
  const results = rows.results();
  if (!results.length) throw new Problem(502,'web_search_no_sources');
  return {summary:text, results};
}

export class WebSearch {
  private key = '';
  private changed = new AbortController();
  private readonly store: Store;
  private readonly core: Core;
  private readonly vault?: ModelVault;
  private readonly plan?: ChatGptPlan;
  constructor(store:Store, core:Core, vault?:ModelVault, plan?:ChatGptPlan) {
    this.store = store;
    this.core = core;
    this.vault = vault;
    this.plan = plan;
    const entry = vault?.read(core).get(vaultKey);
    if (entry?.base === searchUrl) this.key = entry.key;
  }

  private preference() {
    return this.store.kv<Preference>(settingsKey,{choice:'auto', revision:''});
  }

  binding(): SearchBinding | undefined {
    const {choice,revision} = this.preference();
    if (choice === 'exa') return {service:'exa',revision};
    if (choice === 'brave' && this.key) return {service:'brave',revision};
    if (choice !== 'auto' || !this.plan) return;
    const {providers,active} = this.store.settings();
    const provider = providers.find(item => item.id === active);
    if (provider?.kind !== 'chatgpt' || !provider.model || !provider.planAccount) return;
    const account = this.plan.view(true).accounts.find(item => item.id === provider.planAccount);
    if (!account?.signedIn || !account.sharing || account.quotaPaused) return;
    const identity = JSON.stringify([revision,account.id,provider.model]);
    return {service:'chatgpt', account:account.id, model:provider.model,
      revision:createHash('sha256').update(identity).digest('hex')};
  }

  view(): SearchSettings {
    return {choice:this.preference().choice, active:this.binding()?.service, hasBraveKey:!!this.key,
      persistent:this.vault?.supported() ?? false};
  }

  sourceUrl(session: string, id: string, index: unknown) {
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= 5) throw new Problem(400,'invalid_input');
    const call = this.store.db.prepare(`SELECT output FROM plugin_calls
      WHERE session=? AND id=? AND plugin=? AND tool='search' AND status='done'
      AND runner_revision IS NULL AND gateway_target LIKE 'web:%'`).get(session,id,webSearchToolId);
    const url = typeof call?.output === 'string' && resultUrl(JSON.parse(call.output)?.results?.[index]?.url);
    if (!url) throw new Problem(404,'missing');
    return url.href;
  }

  save(input: Record<string,unknown>) {
    const {forget} = input;
    const previous = this.preference().choice;
    const choice = forget ? (previous === 'brave' ? 'auto' : previous) : input.choice;
    if (choice !== 'auto' && choice !== 'exa' && choice !== 'brave') throw new Problem(400,'invalid_input');
    const key = input.key === undefined ? '' : input.key;
    if (typeof key !== 'string' || (key && (choice !== 'brave' || !/^[\x21-\x7e]{1,512}$/.test(key))) ||
        (forget !== undefined && typeof forget !== 'boolean') || (forget && input.choice !== undefined)) throw new Problem(400,'invalid_input');
    if (choice === 'brave' && !key && !this.key) throw new Problem(400,'web_search_key');
    const update = this.vault && (forget || key && this.vault.supported())
      ? {vault:this.vault,core:this.core,id:vaultKey,entry:forget?undefined:{base:searchUrl,key}}
      : undefined;
    saveWithVault(this.store, () => {
      if (choice !== previous || key) this.store.put(settingsKey,{choice,revision:randomUUID()});
    }, update);
    if (key || forget) this.key = key;
    if (choice !== previous || key) {
      this.changed.abort();
      this.changed = new AbortController();
    }
    return this.view();
  }

  async run(args:PluginArguments, binding:SearchBinding, signal?:AbortSignal, onUsage?: (usage:TokenUsage)=>void) {
    const query = publicSearchQuery(args);
    if (!query) throw new Problem(400,'web_search_unavailable');
    const deadline = AbortSignal.timeout(binding.service === 'chatgpt' ? 90_000 : 30_000);
    const changed = this.changed.signal;
    const pending = AbortSignal.any(signal ? [signal,changed,deadline] : [changed,deadline]);
    const check = () => {
      pending.throwIfAborted();
      const now = this.binding();
      if (now?.revision !== binding.revision || now.service !== binding.service) throw new Problem(409,'web_search_changed');
    };
    try {
      check();
      const provider = searchServices[binding.service];
      let data: {results:SearchResult[]; summary?:string};
      if (binding.service === 'exa') data = await exa(query,pending);
      else if (binding.service === 'brave') data = await brave(query,this.key,pending);
      else if (this.plan && binding.model && binding.account) {
        const {account,model} = binding;
        const response = await this.plan.use(account,pending,(token,request) => {
          check();
          return searchWithChatGpt(model,token,query,request);
        });
        onUsage?.(response.usage);
        data = citedResults(response);
      } else throw new Problem(409,'web_search_unavailable');
      check();
      return {provider,...data};
    } catch (error) {
      if (signal?.aborted) throw new Problem(409,'tool_cancelled');
      if (changed.aborted) throw new Problem(409,'web_search_changed');
      if (deadline.aborted) throw new Problem(504,'web_search_timeout');
      if (error instanceof Problem) throw error;
      throw new Problem(502,'web_search_failed');
    }
  }
}
