import type { CatalogModel } from '../shared/model-catalog.js';
import type { ChatGptAccountView } from '../shared/chatgpt-plan.js';
import type { Provider, ReasoningLevel, UIProvider, WorkspaceBoot } from '../shared/contracts.js';
import { chatGptProvider, fetchChatGptModels } from './chatgpt-plan.js';
import { loadCatalog, modelServices } from './model-catalog.js';
import { newModelDraft, type ModelKeyOptions } from './model-drafts.js';
import { api } from './ui.js';

export type ModelSource = {
  title: string;
  detail: string;
  profiles: UIProvider[];
} & ({ account: ChatGptAccountView; provider?: never } | { provider: UIProvider; account?: never });

export type ModelChoice = {
  id: string;
  label: string;
  saved?: UIProvider;
  create?(): {provider:Provider;copyKeyFrom?:string};
};
export type SaveModel = (id: string, provider?: Provider, keys?: ModelKeyOptions) => Promise<boolean>;

export function modelSources(profiles: UIProvider[], accounts: ChatGptAccountView[], planName: string) {
  const sources: ModelSource[] = [];
  for (const account of accounts) {
    if (!account.signedIn || !account.sharing || account.quotaPaused) continue;
    sources.push({account, title:planName, detail:account.label,
      profiles:profiles.filter(p=>p.kind==='chatgpt' && p.planAccount===account.id)});
  }
  const bySource = new Map<string, ModelSource>();
  for (const provider of profiles) {
    if (provider.kind==='chatgpt' || (!provider.model && !provider.hasKey)) continue;
    const id=provider.modelSourceId ?? provider.id;
    let source=bySource.get(id);
    if (!source) {
      source={provider, title:provider.name, detail:new URL(provider.base).host, profiles:[]};
      bySource.set(id,source);
      sources.push(source);
    }
    source.profiles.push(provider);
  }
  // Two credentials can share both a display name and a host.
  const duplicates = sources.filter(s=>sources.some(other=>other!==s && other.title===s.title && other.detail===s.detail));
  for (const source of duplicates) {
    source.detail='#'+(sources.indexOf(source)+1)+' · '+source.detail;
  }
  return sources;
}

type Discovery = {models:string[];supportedEfforts?:Record<string,ReasoningLevel[]>};

function apiModel(origin:UIProvider, id:string, info?:CatalogModel, supportedEfforts?:ReasoningLevel[]):ModelChoice {
  return {id,label:info?.name || id,create:()=>{
    const {copiedFrom,hasKey,...draft}=newModelDraft(origin);
    return {copyKeyFrom:copiedFrom,provider:{...draft,model:id,promptCache:origin.promptCache,supportedEfforts,
      context:info?.context && info.context>=1024 ? Math.min(2_000_000,info.context) : draft.context,
      ...(info?.rates ? {inputRate:info.rates[0],outputRate:info.rates[1],ratesKnown:true} : {})}};
  }};
}

export function manualModel(source:ModelSource|undefined, query:string) {
  const id=query.trim();
  if (source?.provider && id && id.length<=160 && !/[\u0000-\u001f]/.test(id)) {
    const saved=source.profiles.find(p=>p.model===id);
    return saved ? {id,label:id,saved} : apiModel(source.provider,id);
  }
}

export async function discoverModels(source:ModelSource, boot:WorkspaceBoot, signal:AbortSignal): Promise<ModelChoice[]> {
  if (source.account) {
    const account=source.account.id;
    const models=await fetchChatGptModels(account,boot.core,signal);
    return models.map(model=>({
      id:model.slug,label:model.name,saved:source.profiles.find(p=>p.model===model.slug),
      create:()=>({provider:chatGptProvider(source.profiles,account,model)}),
    }));
  }
  const origin=source.provider;
  const [data] = await Promise.all([
    api<Discovery>('models',{provider:origin},boot.core,signal,boot.project?.id),
    // Optional, bundled context and price hints. Only the endpoint supplies selectable IDs.
    loadCatalog().catch(()=>undefined),
  ]);
  const catalog=modelServices([origin]).find(service=>service.profiles.includes(origin));
  const metadata=new Map(catalog?.models.map(model=>[model.id,model]));
  const saved=new Map(source.profiles.map(p=>[p.model,p]));
  return data.models.map(id=>{
    const info=metadata.get(id);
    if (saved.has(id)) return {id,label:info?.name || id,saved:saved.get(id)};
    const efforts=data.supportedEfforts;
    return apiModel(origin,id,info,efforts && Object.hasOwn(efforts,id)?efforts[id]:undefined);
  });
}
