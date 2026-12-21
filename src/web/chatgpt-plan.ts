import { openAiApi, chatGptUsageUrl } from '../shared/chatgpt-plan.js';
import type { ChatGptModel, ChatGptPlanView } from '../shared/chatgpt-plan.js';
import { effortOptions, selectedEffort } from '../shared/reasoning.js';
import type { Provider, ReasoningEffort } from '../shared/contracts.js';
import { err, t } from './i18n.js';
import { getBoot } from './state.js';
import { api, core, E, opts, toast } from './ui.js';
import { fitSelects } from './select-content.js';

const route = 'chatgpt-plan';

export async function fetchChatGptModels(account: string, target: typeof core, owner: AbortSignal) {
  const timeout = AbortSignal.timeout(16_000);
  const signal = AbortSignal.any([owner, timeout]);
  try {
    const result = await api<{ models: ChatGptModel[] }>(route,{action:'models',account},target,signal);
    return result.models;
  } catch (error) {
    if (timeout.aborted && !owner.aborted) throw new Error(t('chatGptModelsTimeout'));
    throw error;
  }
}

export function chatGptProvider(profiles: readonly Provider[], account: string, model: ChatGptModel): Provider {
  const saved=profiles.find(p=>p.kind==='chatgpt' && p.planAccount===account && p.model===model.slug);
  const profile:Provider = saved ? {...saved} :
    {id:crypto.randomUUID(),name:'ChatGPT',kind:'chatgpt',base:openAiApi,env:'',
      model:model.slug,planAccount:account,context:model.context??32768,inputRate:0,outputRate:0};
  if (model.supportedEfforts) profile.supportedEfforts=model.supportedEfforts;
  profile.effort=selectedEffort(profile);
  return profile;
}

function openChatGptUsage(event: MouseEvent) {
  if (!window.nuvoraWindow) return;
  event.preventDefault();
  void api(route,{action:'usage'}).catch(error=>toast(error.message));
}

export function mountChatGptPlan(content: HTMLElement, reload: () => Promise<void>) {
  const card = content.querySelector<HTMLElement>('[data-chatgpt-plan]');
  if (!card) return () => {};
  const target = core;
  const owners = new AbortController();
  let state: ChatGptPlanView | undefined;
  let accountId = getBoot().settings.providers.find(item => item.id===getBoot().settings.active)?.planAccount ?? '';
  let seenLogin = '';
  let authUrl = '';
  let available: ChatGptModel[] | undefined;
  let selectedModel = '';
  let draft:Provider|undefined;
  function selectModel(slug:string) {
    selectedModel=slug;
    const model=available?.find(item=>item.slug===slug);
    draft=model ? chatGptProvider(getBoot().settings.providers,accountId,model) : undefined;
  }
  let notice = '';
  let busy = false, polling = false, actions = 0;
  let loadingModels = false;
  const current = () => !owners.signal.aborted && core===target;
  const account = () => state?.accounts.find(item=>item.id===accountId);
  const action = (name: string, label: string, primary=false) =>
    `<button type="button" class="btn${primary?' primary':''}" data-plan-action="${name}" ${busy?'disabled':''}>${E(t(label))}</button>`;

  function draw() {
    if (!current()) return;
    const profile = account();
    const levels=draft ? effortOptions(draft) : [];
    const managed = `<a href="${chatGptUsageUrl}" target="_blank" rel="noopener noreferrer" data-plan-usage>${E(t('chatGptManage'))}</a>`;
    const status = loadingModels ? t('chatGptModelsLoading') : notice || (state?.loginIssue ? err(state.loginIssue) : '');
    const signIn = state?.pending ? `
      <span>${E(t('chatGptPending'))}</span>
      ${authUrl ? `<a class="btn primary" href="${E(authUrl)}" target="_blank" rel="noopener noreferrer">${E(t('chatGptOpenBrowser'))}</a>` : ''}
      ${!authUrl ? action('open','chatGptOpenBrowser') : ''}${action('cancel','cancel')}` : action('login','chatGptContinue',true);
    card!.innerHTML = `
      <div class="chatgpt-plan-heading"><h4>${E(t('chatGptPlan'))}</h4>${managed}</div>
      <p class="hint">${E(t('chatGptPlanHint'))}</p>
      ${state ? '' : `<p role="status" class="hint">${E(status || t('processing'))}</p>`}
      ${state?.accounts.length ? `<div class="field"><label for="plan-account">${E(t('chatGptAccount'))}</label>
        <select id="plan-account" ${busy?'disabled':''}>${opts(state.accounts.map(item=>[item.id,item.label]),accountId)}</select></div>` : ''}
      ${profile ? `<p class="hint" data-plan-state="${profile.sharing?'sharing':profile.signedIn?'disabled':'signed-out'}">${E(t(
        profile.sharing?'chatGptUsing':profile.signedIn?'chatGptDisabled':'chatGptSignedOut'))}</p>` : ''}
      ${profile?.quotaPaused ? `<p class="hint" role="status">${E(err('chatgpt_quota'))}</p><div class="actions">${action('resume','chatGptResume')}</div>` : ''}
      ${state && !state.persistent ? `<p class="hint">${E(t('chatGptMemory'))}</p>` : ''}
      ${state && status ? `<p class="hint" role="status">${E(status)}</p>` : ''}
      ${state ? `<div class="actions">
        ${state.pending||!profile ? signIn : action('reauthorize',profile.sharing?'chatGptReconnect':'chatGptContinue',!profile.sharing)}
        ${!state.pending&&profile ? action('login','chatGptAddAccount') : ''}
        ${profile?.signedIn&&!state.pending ? action('signout','chatGptSignOut') : ''}
      </div>` : ''}
      ${profile?.sharing ? `<div class="field model-field"><label for="plan-model">${E(t('model'))}</label>
        <div><select id="plan-model" ${busy||!available?.length?'disabled':''}>
          ${opts([['',t('choose')],...(available??[]).map(model=>[model.slug,model.name])],selectedModel)}</select>
        ${action('models','fetchModels')}</div></div>
        ${draft ? `<div class="field"><label for="plan-effort">${E(t('reasoningEffort'))}</label>
          <select id="plan-effort" ${busy||levels.length<2?'disabled':''}>
          ${opts(levels.map(level=>[level,t('effort_'+level)]),selectedEffort(draft))}</select></div>` : ''}
        <div class="actions">${action('use','chatGptUseModel',true)}</div>` : ''}`;
    fitSelects(card!);
    const use = card!.querySelector<HTMLButtonElement>('[data-plan-action=use]');
    if (use && !selectedModel) use.disabled = true;
  }

  function apply(next: ChatGptPlanView) {
    const previous = accountId;
    if (next.lastAccount && next.lastAccount!==seenLogin && (state?.pending || !accountId)) {
      seenLogin=next.lastAccount;
      accountId=next.lastAccount;
    }
    if (next.pending) seenLogin='';
    if (!next.accounts.some(item=>item.id===accountId)) accountId=next.accounts[0]?.id??'';
    if (accountId!==previous || !next.accounts.some(item=>item.id===accountId && item.sharing)) {
      available=undefined;
      selectModel('');
    }
    if (!next.pending) authUrl='';
    state=next;
  }

  async function fetchModels() {
    loadingModels=true;draw();
    try {
      const models = await fetchChatGptModels(accountId,target,owners.signal);
      if (!current()) return;
      available=models;
      const active = getBoot().settings.providers.find(item=>item.id===getBoot().settings.active && item.planAccount===accountId);
      const previous=draft;
      selectModel(models.some(model=>model.slug===selectedModel) ? selectedModel :
        models.some(model=>model.slug===active?.model) ? active!.model : '');
      if (draft && previous?.model===draft.model) draft.effort=selectedEffort({...draft,effort:previous.effort});
      if (!models.length) notice=t('chatGptNoModels');
    } finally { loadingModels=false; }
  }

  async function refresh() {
    const before=state, started=actions;
    const next=await api<ChatGptPlanView>(route,undefined,target,owners.signal);
    // A poll that left before a user action describes the state that action replaced.
    if (!current() || started!==actions) return;
    apply(next);
    if (JSON.stringify(next)!==JSON.stringify(before)) draw();
    if (before?.pending && !next.pending && !next.loginIssue && account()?.sharing) {
      await run(fetchModels);
    }
  }

  async function run(work: () => Promise<void> | void) {
    if (!current() || busy) return;
    busy=true;actions++;notice='';draw();
    try { await work(); }
    catch (error) { notice=error instanceof Error ? error.message : t('error'); }
    finally { busy=false;draw(); }
  }

  card.addEventListener('change', event => {
    const input = event.target;
    if (!(input instanceof HTMLSelectElement)) return;
    if (input.id==='plan-account') {
      accountId=input.value; available=undefined; selectModel(''); notice=''; draw();
      if (account()?.sharing) void run(fetchModels);
    }
    if (input.id==='plan-model') {
      selectModel(input.value);
      draw();
      card.querySelector<HTMLSelectElement>('#plan-model')?.focus();
    }
    if (input.id==='plan-effort' && draft) {
      draft.effort=input.value as ReasoningEffort;
    }
  },{ signal:owners.signal });

  card.addEventListener('click', event => {
    const node = event.target instanceof Element ? event.target : undefined;
    if (node?.closest('[data-plan-usage]')) { openChatGptUsage(event); return; }
    const name = node?.closest<HTMLElement>('[data-plan-action]')?.dataset.planAction;
    if (!name) return;
    void run(async () => {
      if (name==='login' || name==='reauthorize' || name==='open') {
        const result = await api<{ url?: string; plan: ChatGptPlanView }>(route,{
          action:name==='open'?'open':'login',...(name==='reauthorize'?{account:accountId,consent:account()?.signedIn===true&&!account()?.sharing}:{}),
        },target);
        apply(result.plan);
        if (result.url && new URL(result.url).origin==='https://auth.openai.com') authUrl=result.url;
      } else if (name==='cancel' || name==='resume') {
        apply(await api<ChatGptPlanView>(route,{action:name,account:accountId},target));
      } else if (name==='signout') {
        const result=await api<{ revoked: boolean; plan: ChatGptPlanView }>(route,{action:name,account:accountId},target);
        apply(result.plan);
        if (!result.revoked) notice=t('chatGptRevocationUnconfirmed');
        if (current()) await reload();
      } else if (name==='models') {
        await fetchModels();
      } else if (name==='use') {
        if (!draft || draft.planAccount!==accountId) return;
        await api('settings',{active:draft.id,provider:draft},target);
        if (current()) { await reload(); toast(t('saved')); }
      }
    });
  },{ signal:owners.signal });

  draw();
  void refresh().catch(error=>{notice=error.message;draw();});
  const poll=setInterval(()=>{
    if (!state?.pending || busy || polling || !current()) return;
    polling=true;
    void refresh().catch(()=>{}).finally(()=>{polling=false;});
  },1000);
  return () => { owners.abort(); clearInterval(poll); };
}
