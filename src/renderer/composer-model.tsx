import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { ArrowLeft, Check, ChevronDown, ChevronRight, Plus, RefreshCw, Search, Server } from 'lucide-solid';
import { providerLimit, type UIProvider, type WorkspaceBoot } from '../shared/contracts.js';
import type { ChatGptPlanView } from '../shared/chatgpt-plan.js';
import { api } from '../web/ui.js';
import { shortcutIsComposing } from './shortcut-input.js';
import { discoverModels, manualModel, modelSources, type ModelChoice, type ModelSource, type SaveModel } from '../web/composer-models.js';

export function ComposerModel(props:{
  boot:WorkspaceBoot;
  active?:UIProvider;
  disabled:boolean;
  save:SaveModel;
  add():void;
  say(key:string):string;
}) {
  const t=props.say;
  let menu!:HTMLDivElement, trigger!:HTMLButtonElement, search!:HTMLInputElement, list!:HTMLDivElement;
  const profiles=()=>props.boot.settings.providers;
  const configured=()=>profiles().some(p=>p.model || p.hasKey);
  const [visible,setVisible]=createSignal(false);
  const [plan,setPlan]=createSignal<ChatGptPlanView>();
  const [accountError,setAccountError]=createSignal('');
  const [source,setSource]=createSignal<ModelSource>();
  const [choices,setChoices]=createSignal<ModelChoice[]>([]);
  const [loading,setLoading]=createSignal(false);
  const [error,setError]=createSignal('');
  const [query,setQuery]=createSignal('');
  const [limit,setLimit]=createSignal(50);
  const [remember,setRemember]=createSignal(false);
  let owner:AbortController|undefined, discovery:AbortController|undefined;
  const title=()=>[props.active?.model,props.active?.name,props.active?.planLabel].filter(Boolean).join(' · ');
  const sources=createMemo(()=>visible() ? modelSources(profiles(),plan()?.accounts??[],t('chatGptService')) : []);
  const matches=(...parts:string[])=>parts.join(' ').toLowerCase().includes(query().trim().toLowerCase());
  const services=createMemo(()=>sources().filter(s=>matches(s.title,s.detail)));
  const profileLabel=(p:UIProvider)=>{
    const item=sources().find(s=>s.profiles.some(m=>m.id===p.id));
    if (p.kind==='chatgpt') return item?.detail || p.planLabel || p.name;
    return item && sources().some(s=>s!==item && s.title===item.title) ? item.title+' · '+item.detail : p.name;
  };
  const unavailable=(p:UIProvider)=>p.kind==='chatgpt' && (plan() ?
    !sources().some(s=>s.account?.id===p.planAccount) : p.hasKey===false);
  const saved=createMemo(()=>{
    if (!visible()) return [];
    const id=query().trim();
    return profiles().filter(p=>p.model && matches(p.model,p.name,profileLabel(p)))
      .sort((a,b)=>Number(b.model===id)-Number(a.model===id) ||
        Number(b.id===props.active?.id)-Number(a.id===props.active?.id));
  });
  const results=createMemo(()=>{
    const filtered=choices().filter(item=>matches(item.label,item.id));
    const exact=filtered.findIndex(item=>item.id===query().trim());
    if (exact>0) filtered.unshift(...filtered.splice(exact,1));
    return filtered;
  });
  const manual=createMemo(()=>!loading() && results()[0]?.id!==query().trim() && manualModel(source(),query()));
  const atLimit=()=>profiles().length>=providerLimit;
  const resetSearch=()=>{
    setQuery('');
    setLimit(50);
    list.scrollTop=0;
    if (matchMedia('(pointer:fine)').matches) search.focus({preventScroll:true});
  };
  function back() {
    discovery?.abort();
    setSource(undefined);
    setChoices([]);
    setLoading(false);
    setError('');
    setRemember(false);
    resetSearch();
  }
  function close() {
    owner?.abort();
    discovery?.abort();
    setVisible(false);
    setSource(undefined);
    setChoices([]);
    setPlan(undefined);
  }
  onCleanup(close);
  // Discard menus owned by another project, account configuration or adapter.
  const scope=()=>JSON.stringify([props.boot.core,props.boot.project?.id,props.boot.pluginRevision,
    props.boot.settings.active,profiles()]);
  let openedFor='';
  createEffect(()=>{
    if (visible() && (scope()!==openedFor || props.disabled)) menu.hidePopover();
  });
  function add(){
    menu.hidePopover();
    trigger.focus({preventScroll:true});
    props.add();
  }
  async function open() {
    close();
    openedFor=scope();
    const controller=owner=new AbortController();
    setAccountError('');
    setVisible(true);
    back();
    // This only inspects the local login state. No remote model lists are
    // requested until the user opens one particular service.
    try {
      const plan=await api<ChatGptPlanView>('chatgpt-plan',undefined,props.boot.core,controller.signal);
      if (!controller.signal.aborted) setPlan(plan);
    } catch(reason) {
      if (!controller.signal.aborted) setAccountError((reason as Error).message);
    }
    if (!controller.signal.aborted && menu.matches(':popover-open') && !configured() && !sources().length) add();
  }
  async function browse(service:ModelSource) {
    discovery?.abort();
    const controller=discovery=new AbortController();
    if (source()!==service) {resetSearch();setRemember(false);}
    setSource(service);
    setChoices([]);
    setLoading(true);
    setError('');
    try {
      const data=await discoverModels(service,props.boot,controller.signal);
      if (!controller.signal.aborted) setChoices(data);
    } catch(reason) {
      if (!controller.signal.aborted) setError((reason as Error).message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  function choose(item:ModelChoice) {
    if (props.disabled || !menu.matches(':popover-open') || scope()!==openedFor) return;
    if (item.saved ? unavailable(item.saved) : atLimit()) return;
    const draft=item.saved ? undefined : item.create?.();
    const active=item.saved ?? draft?.provider;
    if (!active) return;
    const keys=draft?.copyKeyFrom ? {copyKeyFrom:draft.copyKeyFrom,...(remember()?{rememberKey:true}:{})} : undefined;
    menu.hidePopover();
    void props.save(active.id,draft?.provider,keys).then(saved=>{
      // Keep typing after a switch, unless the user already moved elsewhere.
      if (saved && trigger.isConnected && !visible() &&
          (document.activeElement===document.body || document.activeElement===trigger))
        document.getElementById('prompt')?.focus({preventScroll:true});
    });
  }
  function navigate(event:KeyboardEvent) {
    if (event.defaultPrevented || !['Enter','ArrowDown','ArrowUp'].includes(event.key)) return;
    if (shortcutIsComposing(event)) {
      // A trailing IME confirmation can otherwise submit the enclosing chat form.
      if (event.key==='Enter' && !event.isComposing && event.keyCode!==229) event.preventDefault();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const buttons=list.querySelectorAll<HTMLButtonElement>('.composer-model-option:enabled,.composer-model-source:enabled,.composer-model-manual:enabled');
    if (event.key==='Enter') {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      // A paused account or profile limit can disable the exact match.
      // Enter must not silently pick another model or connection.
      const first=list.querySelector<HTMLButtonElement>('.composer-model-option');
      if (first?.disabled && first.dataset.model===query().trim()) return;
      // A partial match could also be a private deployment ID. Let the
      // user confirm a specific result instead of silently substituting it.
      if (manual()) buttons[0]?.focus();
      else buttons[0]?.click();
    } else buttons[event.key==='ArrowDown'?0:buttons.length-1]?.focus();
  }
  const placeholder=()=>t(!source()?'composerModelSearch':source()?.provider?'composerApiFilter':'composerModelFilter');
  const row=(item:ModelChoice,detail:()=>string)=>{
    const selected=()=>Boolean(item.saved && item.saved.id===props.active?.id);
    const locked=()=>item.saved ? unavailable(item.saved) : atLimit();
    return <button type="button" class="composer-model-option" data-provider-id={item.saved?.id} data-model={item.id}
      aria-pressed={selected()} title={[item.id,detail()].filter(Boolean).join(' · ')} disabled={locked()}
      onClick={()=>choose(item)}>
      <span><strong>{item.label}</strong>
        <Show when={detail() || (item.saved && locked())}>
          <small>{detail()}{item.saved && locked()?' · '+t('modelUnavailable'):''}</small>
        </Show>
      </span>
      <Show when={selected()}><Check size={16} aria-hidden="true"/></Show>
    </button>;
  };
  return <>
    <button type="button" ref={trigger} class={configured()?'model-select':'composer-tool model-add-control'}
      value={props.active?.model?props.active.id:''} popovertarget="composer-model-menu"
      aria-label={configured()?t('model')+' · '+(title() || t('choose')):t('addModel')}
      title={configured()?title() || t('model'):t('addModel')} disabled={props.disabled}>
      <Show when={configured()} fallback={<><Plus size={15} aria-hidden="true"/><span>{t('addModel')}</span></>}>
        <span class="model-name">{props.active?.model || t('model')}</span>
        <Show when={props.active?.model}><span class="model-origin">{props.active?.name}</span></Show>
        <ChevronDown size={14} aria-hidden="true"/>
      </Show>
    </button>
    <div ref={menu} id="composer-model-menu" class="compose-options composer-model-menu" popover="auto"
      role="group" aria-label={t('model')}
      onBeforeToggle={event=>event.newState==='open'?void open():close()}
      onToggle={()=>{if(visible() && matchMedia('(pointer:fine)').matches && !menu.contains(document.activeElement)) search.focus({preventScroll:true});}}>
      <Show when={source()}>{service=>
        <div class="composer-model-heading">
          <button type="button" aria-label={t('back')} onClick={back}><ArrowLeft size={17} aria-hidden="true"/></button>
          <span><strong>{service().title}</strong><small>{service().detail}</small></span>
          <button type="button" title={t('refresh')} aria-label={t('refresh')} disabled={loading()} onClick={()=>void browse(service())}>
            <RefreshCw size={15} aria-hidden="true"/>
          </button>
        </div>
      }</Show>
      <label class="composer-model-filter">
        <Search size={16} aria-hidden="true"/>
        <input type="search" ref={search} class="composer-model-search" value={query()} autocomplete="off" spellcheck={false}
          placeholder={placeholder()} aria-label={placeholder()}
          onKeyDown={navigate} onInput={e=>{ setQuery(e.currentTarget.value);setLimit(50);list.scrollTop=0; }}/>
      </label>
      <div ref={list} class="composer-model-list">
        <Show when={source()} fallback={<>
          <Show when={saved().length}>
            <h4>{t('composerSavedModels')}</h4>
            <For each={saved()}>{p=>row({id:p.model,label:p.model,saved:p},()=>profileLabel(p))}</For>
          </Show>
          <Show when={services().length}>
            <h4>{t('provider')}</h4>
            <For each={services()}>{service=>
              <button type="button" class="composer-model-source" data-provider-id={service.provider?.id}
                data-account={service.account?.id} title={[service.title,service.detail,t('fetchModels')].join(' · ')} onClick={()=>void browse(service)}>
                <Server size={15} aria-hidden="true"/>
                <span><strong>{service.title}</strong><small>{service.detail}</small></span>
                <ChevronRight size={16} aria-hidden="true"/>
              </button>
            }</For>
          </Show>
          <Show when={!saved().length && !services().length && plan()}><p role="status">{t('composerNoModels')}</p></Show>
          <Show when={accountError()}><p role="status">{accountError()}</p></Show>
        </>}>
          <Show when={loading()}><p role="status">{t('composerModelLoading')}</p></Show>
          <Show when={error()}><p role="alert">{error()}</p>
            <button class="footer-link" type="button" onClick={()=>void browse(source()!)}>{t('retry')}</button>
          </Show>
          <Show when={!error() && !loading() && !results().length}><p role="status">{t('composerNoModels')}</p></Show>
          <Show when={atLimit()}><p role="status">{t('composerModelLimit')}</p></Show>
          <For each={results().slice(0,limit())}>{item=>row(item,()=>item.id===item.label?'':item.id)}</For>
          <Show when={manual()}>{item=>
            <button type="button" class="composer-model-manual" disabled={!item().saved && atLimit()} onClick={()=>choose(item())}>
              <Plus size={15} aria-hidden="true"/><span><strong>{t('composerUseId')}</strong><small>{item().id}</small></span>
            </button>
          }</Show>
          <Show when={results().length>limit()}>
            <button type="button" class="footer-link" onClick={()=>setLimit(n=>n+50)}>{t('composerModelMore')}</button>
          </Show>
        </Show>
      </div>
      <Show when={source()?.provider?.rememberedKey && props.boot.modelKeyStorage && (choices().some(c=>!c.saved) || manual())}>
        <label class="composer-model-remember"><input type="checkbox" checked={remember()}
          onChange={event=>setRemember(event.currentTarget.checked)}/>{t('rememberModelKey')}</label>
      </Show>
      <button type="button" class="footer-link composer-model-add" onClick={add}>
        <Plus size={16} aria-hidden="true"/>{t('addModel')}
      </button>
    </div>
  </>;
}
