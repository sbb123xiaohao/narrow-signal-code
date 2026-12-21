import { pluginLabels } from '../shared/plugin-labels.js';
import { fitSelects } from './select-content.js';
import { bindPreferenceSearch, revealPreference } from './preference-search.js';
import { runtimeSettings } from './runtime-settings.js';
import { themePicker } from './theme-picker.js';
import {t,lang,languages} from './i18n.js';
import {E,api,btn,core,count,daily,date,dialog,ib,icon,modal,opts,projectId,titlebar,toast,sessionName} from './ui.js';
import {getBoot,getOver,getView,provider,workspace,type WorkspaceBoot} from './state.js';
import {modelKeySource,modelProfileLabel,newModelDraft,type ModelDraft} from './model-drafts.js';
import {searchServices, type SearchSettings} from '../shared/web-search.js';
import {pref,hasBg} from './appearance.js';
import {desktopPetSettings,personalization,readDesktopPetVisibility,readStartup} from './personalization.js';
import {loadCatalog,modelCatalogLoaded,modelServices,officialModelConnections,type ModelService} from './model-catalog.js';
import {livePanel} from './live-sync.js';
import type {LiveStatus,SharedConversation} from '../shared/live-sync.js';
import {emailLoginForm,recoveryForm,securityPanel} from './account-security.js';
import {studioOrigin,type SyncAccountState} from '../shared/account-security.js';
import type {SyncSubscription} from '../shared/subscription.js';
import { effortOptions, selectedEffort } from '../shared/reasoning.js';
import type {ConnectionsSnapshot, Kind, ReasoningEffort, ReasoningLevel} from '../shared/contracts.js';
import {sandboxModes, type IsolationBackendStatus} from '../shared/permissions.js';
import {sandboxModeLabel,sandboxSummary} from './sandbox-labels.js';
export let section='models';
let settingsTicket=0, loadingSection='';
let candidate:ModelDraft|null=null;
let selectedService:string|null=null;
const chatGptService='chatgpt-plan';
const customService:ModelService={id:'custom',name:'',models:[],profiles:[]};
type BackupItem={id:string;title:string;created:number};
let remote:SyncAccountState={connected:false,base:'',email:'',totp:false,security:null,liveSupported:false,pendingEmail:''};
let backups:BackupItem[]=[],threads:SharedConversation[]=[],seed='',syncIssue='';
let subscription:SyncSubscription|undefined;
let liveStatus:LiveStatus={state:'local',enabled:false};
let recovering=false,draftEmail='';
export const remoteState=()=>remote;
export function accountScreen(recover:boolean,form?:HTMLFormElement|null){
  recovering=recover;
  if(!form)return;
  const values=new FormData(form);
  if(values.has('email'))draftEmail=String(values.get('email'));
}
export const field=(key:string,body:string)=>`<label class="field"><span>${E(t(key))}</span>${body}</label>`;
const input=(name:string,value:unknown,type='text',extra='')=>`<input name="${E(name)}" type="${E(type)}" value="${E(value)}" ${extra}>`;
const check=(name:string,yes:boolean,label:string,mark?:string,hint?:string)=>`<label class="preference-row preference-switch">
  <span>${mark?icon(mark,17):''}${hint?`<span class="preference-label">${E(t(label))}<small>${E(t(hint))}</small></span>`:E(t(label))}</span>
  <input name="${E(name)}" type="checkbox" role="switch" ${yes?'checked':''}>
</label>`;
const save=()=>`<footer class="preferences-save"><button class="btn primary" type="submit">${icon('check',16)} ${E(t('save'))}</button></footer>`;
const contextPresets=[['8192','8K'],['12288','12K'],['32768','32K'],['65536','64K'],['131072','128K'],['262144','256K'],['524288','512K'],['1048576','1M']];
function currentModelService(services=modelServices(getBoot().settings.providers)) {
  if(selectedService===customService.id)return customService;
  if(selectedService!==null)return services.find(service=>service.id===selectedService);
  const active=provider();
  if(active.model)return services.find(service=>service.profiles.some(profile=>profile.id===active.id));
}
function serviceChoices(services:ModelService[],selection:string) {
  const names=new Map<string,number>();
  for(const service of services)names.set(service.name,(names.get(service.name)??0)+1);
  const choices=services.map(service=>[service.id,service.connection&&(names.get(service.name)??0)>1
    ?service.name+' · '+service.connection.base:service.name]);
  return opts([['',t('choose')],[customService.id,t('customModelService')],...choices,[chatGptService,t('chatGptService')]],selection);
}
function modelChoices(service:ModelService,profile:ModelDraft,discovered:string[]=[]){
  const saved=service.profiles.filter(p=>p.model);
  const known=new Map(service.models.map(model=>{
    const label=model.name===model.id?model.id:model.name+' · '+model.id;
    return [model.id,model.deprecated?label+' · '+t('catalogDeprecated'):label];
  }));
  for(const id of discovered)if(!known.has(id))known.set(id,id);
  const available=[...known].filter(([id])=>!saved.some(p=>p.model===id));
  const selected=saved.some(p=>p.id===profile.id)?'saved:'+profile.id
    :available.some(([id])=>id===profile.model)?'model:'+profile.model:'';
  return opts([['',t('choose')],['manual',t('manualModelId')]],selected)+
    (saved.length?`<optgroup label="${E(t('savedModels'))}">${opts(saved.map(p=>['saved:'+p.id,modelProfileLabel(p)]),selected)}</optgroup>`:'')+
    (available.length?`<optgroup label="${E(t('availableModels'))}">${opts(available.map(([id,label])=>['model:'+id,label]),selected)}</optgroup>`:'');
}
// Discovery belongs to the open form and the endpoint that returned it.
type ModelLevels = Record<string,ReasoningLevel[]>;
const discoveries = new WeakMap<HTMLFormElement,{base:string;kind:string;levels:ModelLevels}>();
function formModel(form:HTMLFormElement) {
  const data=new FormData(form);
  const model=String(data.get('model')??'').trim(), kind=data.get('kind') as Kind, base=String(data.get('base'));
  const discovery=discoveries.get(form);
  const saved=candidate??provider();
  const supportedEfforts=discovery?.base===base && discovery.kind===kind && Object.hasOwn(discovery.levels,model)
    ? discovery.levels[model]
    : saved.base===base && saved.kind===kind && saved.model===model ? saved.supportedEfforts : undefined;
  return {kind,model,supportedEfforts};
}
export function updateModelEfforts(form:HTMLFormElement) {
  const select=form.querySelector<HTMLSelectElement>('#provider-effort');
  if(!select)return;
  const model=formModel(form);
  const levels=effortOptions(model);
  const chosen=selectedEffort({...model,effort:select.value as ReasoningEffort});
  select.innerHTML=opts(levels.map(level=>[level,t('effort_'+level)]),chosen);
  fitSelects(form);
  select.disabled=levels.length===1;
}
function models(){
  const boot = getBoot();
  const services=modelServices(boot.settings.providers);
  const service=currentModelService(services);
  const chatGptSelected=selectedService===chatGptService;
  const servicePicker=`
    <div class="preferences-page-heading">
      <h3>${E(t('models'))}</h3>
      <div class="actions">${btn('provider-account',t('providerAccount'),'meter','btn')}${btn('provider-add',t('addModel'),'plus','btn model-add-button')}</div>
    </div>
    <div class="model-service-picker">
      ${field('provider',`<select id="model-service">${serviceChoices(services,chatGptSelected?chatGptService:service?.id??'')}</select>`)}
    </div>`;
  if(chatGptSelected)return servicePicker+'<section class="preference fields-card chatgpt-plan-card" data-chatgpt-plan></section>';
  if(!service)return servicePicker;
  const model:ModelDraft = candidate ?? provider();
  const saved = boot.settings.providers.some(item => item.id===model.id&&item.model);
  const levels=effortOptions(model);
  const rateBinding=model.ratesKnown?`data-priced-model="${E(model.model)}" data-priced-base="${E(model.base)}" data-priced-kind="${E(model.kind)}"`:'';
  return servicePicker+`<form id="model-form" class="preferences-form" ${rateBinding}>
    ${field('model',`<select id="service-model">${modelChoices(service,model)}</select>`)}
    <input type="hidden" name="id" value="${E(model.id)}">
    <section class="preferences-section">
      <h4>${E(t('preferencesConnection'))}</h4>
      <div class="preference fields-card">
        <div class="fieldgrid">
          ${field('provider',input('name',model.name,'text','required maxlength="80"'))}
          ${field('protocol',`<select name="kind" id="provider-kind">${opts([['compatible','OpenAI-compatible'],['anthropic','Anthropic Messages'],['opencode','OpenCode V2']],model.kind)}</select>`)}
        </div>
        ${field('endpoint',input('base',model.base,'url','required'))}
        <div class="field model-field"><label for="model-id">${E(t('model'))} ID</label>
          <div><input id="model-id" name="model" maxlength="160" value="${E(model.model)}" autocomplete="off" ${saved?'':'required'}>${btn('discover',t('fetchModels'),'refresh','btn')}</div>
          <small id="model-discovery-count" class="hint" role="status"></small>
        </div>
        ${field('secret',input('key','','password','autocomplete="off" placeholder="'+E(model.hasKey?t(model.copiedFrom?'reusedModelKey':'keyPresent'):'••••••')+'"'))}
        ${boot.modelKeyStorage?check('rememberKey',model.rememberedKey===true,'rememberModelKey'):''}
      </div>
    </section>
    <details class="model-advanced">
      <summary>${E(t('advancedModelSettings'))}</summary>
      ${field('env',input('env',model.env))}
      <section class="preferences-section">
        <h4>${E(t('preferencesGeneration'))} · ${E(t(daily?'dailyCore':'workCore'))}</h4>
        <div class="preference fields-card">
          <div class="fieldgrid">
            ${field('window',input('context',model.context,'number','id="context-window" min="1024" max="2000000" required'))}
            ${field('contextPreset',`<select id="context-preset">${opts([['',t('contextCustomWindow')],...contextPresets],String(model.context))}</select>`)}
          </div>
          ${check('contextLimit',model.contextLimit!==false,'contextLocalLimit')}
          <p class="hint model-context-hint">${E(t('contextLimitHint'))}</p>
          ${field('reasoningEffort',`<select name="effort" id="provider-effort" aria-describedby="effort-note" ${levels.length===1?'disabled':''}>${opts(levels.map(e=>[e,t('effort_'+e)]),selectedEffort(model))}</select><small id="effort-note">${E(t('effortHint'))}</small>`)}
          ${check('promptCache',model.promptCache===true,'promptCache')}
        </div>
      </section>
      <section class="preferences-section">
        <h4>${E(t('preferencesRates'))}</h4>
        <div class="preference fields-card">
          <div class="fieldgrid">
            ${field('priceIn',input('inputRate',model.inputRate,'number','min="0" max="10000" step="any" required'))}
            ${field('priceOut',input('outputRate',model.outputRate,'number','min="0" max="10000" step="any" required'))}
          </div>
          <p class="hint" data-model-rates ${model.ratesKnown?'':'hidden'}>${E(t('catalogRateNote'))}</p>
        </div>
      </section>
    </details>
    ${save()}
  </form>`;
}

function wslConnectionFields(connections:ConnectionsSnapshot, activeDistro=connections.wslDistro) {
  const distros=connections.wslDistros;
  return `<div class="connection-header">
    <span class="preference-label"><strong>${E(t('wslDistributions'))}</strong><small>${E(t('workCore'))}</small></span>
    <div class="connection-actions">
      <button type="button" class="btn subtle" data-act="refresh-wsl">${E(t('refresh'))}</button>
      ${distros.length?`<button type="button" class="btn subtle" data-act="start-wsl">${E(t('wslStart'))}</button>`:''}
    </div>
  </div>
  ${distros.length?`<select name="wslDistro" aria-label="${E(t('wslDistributions'))}"><option value="">${E(t('wslDistroDefault'))}</option>${activeDistro&&!distros.some(d=>d.name===activeDistro)?`<option value="${E(activeDistro)}" selected>${E(activeDistro)}</option>`:''}${distros.map(d=>`<option value="${E(d.name)}" ${d.name===activeDistro?'selected':''}>${E(d.name)}${d.isDefault?' ('+E(t('wslDistroDefault'))+')':''} · ${E(d.state==='Running'?t('wslRunning'):d.state==='Stopped'?t('wslStopped'):d.state)} · WSL ${d.version}</option>`).join('')}</select>`:`<p class="hint">${E(t('wslNoneFound'))}</p>`}`;
}

export async function refreshWslSettings(button: HTMLElement | undefined, result?: ConnectionsSnapshot) {
  const row=button?.closest<HTMLElement>('[data-wsl-settings]');
  if(!row)return false;
  const connections=result??await api<ConnectionsSnapshot>('connections',undefined,'work');
  if(!row.isConnected||!modal.open)return false;
  const selection=row.querySelector<HTMLSelectElement>('select[name="wslDistro"]')?.value;
  const focused=document.activeElement===button;
  row.innerHTML=wslConnectionFields(connections,selection);
  fitSelects(row);
  if(focused)row.querySelector<HTMLElement>(`[data-act="${button?.dataset.act}"]`)?.focus();
  return true;
}

// A theme or language change must never wait for WSL or sandbox discovery.
// Only replace the work-specific fields, so pending edits in the form survive.
function bindWorkConnections(details: HTMLDetailsElement) {
  const row=details.querySelector<HTMLElement>('[data-work-connections]')!;
  const target=core, project=projectId;
  const current=()=>row.isConnected && modal.open && core===target && projectId===project;
  let requested=false;
  details.addEventListener('toggle',async()=>{
    if (!details.open || requested || !current()) return;
    requested=true;
    row.textContent=t('processing');
    row.setAttribute('aria-busy','true');
    try {
      const workBoot=target==='work'?getBoot():await api<WorkspaceBoot>('bootstrap',undefined,'work');
      const connections=target==='work' && workBoot.connections?.platform==='windows'
        ? await api<ConnectionsSnapshot>('connections',undefined,'work') : workBoot.connections;
      if (!current()) return;
      const sandbox=workBoot.restrictedCommands;
      row.innerHTML=`
        ${connections?.platform==='windows'?`<div class="preference-row connection-section" data-wsl-settings>${wslConnectionFields(connections)}</div>`:''}
        ${sandbox?.platform==='windows'?`<label class="preference-row preference-select">
          <span class="preference-label"><strong>${E(t('sandboxWindowsMethod'))}</strong><small>${E(t('sandboxWindowsHelp'))} · ${E(t('workCore'))}</small></span>
          <select name="sandboxMode">${opts(sandboxModes.map(mode=>[mode,sandboxModeLabel(mode)]),workBoot.settings.sandboxMode??'auto')}</select>
        </label>`:''}
        ${sandbox?`<p class="hint preference-row" data-sandbox-status role="status">${E(sandboxSummary(sandbox))}</p>`:''}`;
      fitSelects(row);
      restoreGeneral(row);
      const status=row.querySelector<HTMLElement>('[data-sandbox-status]');
      if (status) {
        void api<IsolationBackendStatus>('sandbox/status',undefined,'work').then(result=>{
          if(current())status.textContent=sandboxSummary(result);
        }).catch(()=>{});
      }
    } catch(error) {
      if(!current())return;
      requested=false;
      row.textContent=error instanceof Error?error.message:t('error');
    } finally {
      row.setAttribute('aria-busy','false');
    }
  });
}

let searchSettings: SearchSettings | undefined;

function webSearchSettings() {
  const state = searchSettings ?? getBoot().webSearch;
  const current = state?.choice ?? 'auto';
  const active = state?.active;
  const currentOverview = workspace().overview();
  const runner = currentOverview?.plugins.find(row => row.enabled && row.manifest.id === currentOverview.runtimePlugins?.tools);
  const custom = runner?.manifest.runtime?.tools?.targets?.includes('search') ? runner.manifest.name : undefined;
  const status = custom ? t('searchOverride').replace('{plugin}', () => custom) :
    active ? t('searchUsing').replace('{provider}',searchServices[active]) : t(current === 'brave' ? 'searchKey' : 'searchNeedsSetup');
  const row = (value:string, title:string, hint:string) =>
    `<label class="search-service">
      <input type="radio" name="choice" value="${value}" ${value===current?'checked':''}>
      <span class="preference-label"><strong>${E(title)}</strong><small>${E(t(hint))}</small></span>
    </label>`;
  return `<form id="search-service-form" class="preferences-form" autocomplete="off">
    <div class="preferences-page-heading"><h3>${E(t('webSearchTool'))}</h3></div>
    <section class="preferences-section">
      <p class="search-connection" role="status">${icon('search',17)}<span>${E(status)}</span></p>
      <fieldset class="search-services">
        <legend>${E(t('searchProvider'))}</legend>
        ${row('auto',t('searchPlan'),'searchPlanHint')}
        ${row('exa',searchServices.exa,'searchExaHint')}
        ${row('brave',searchServices.brave,'searchBraveHint')}
      </fieldset>
      <div class="brave-secret">
        ${field('searchKey',input('key','','password','autocomplete="off" maxlength="512" spellcheck="false" placeholder="'+E(state?.hasBraveKey?t('keyPresent'):'••••••')+'"'))}
        <p class="hint">${E(t(state?.persistent?'searchProtected':'searchMemory'))}</p>
      </div>
      ${active!=='chatgpt'?btn('search-plan',t('searchPlanAction'),'shield','btn search-plan-action'):''}
    </section>
    <div class="search-privacy">${icon('shield',16)}<p class="hint">${E(t('searchPrivacy'))}</p></div>
    <footer class="preferences-save">
      <button class="btn primary" type="submit">${icon('check',16)}${E(t('save'))}</button>
      ${state?.hasBraveKey?`<button class="btn danger" type="submit" value="forget" formnovalidate>${E(t('searchForget'))}</button>`:''}
    </footer>
  </form>`;
}

function general(){
  const {connections,settings}=getBoot();
  const clouds=settings.cloudConnections??[];
  const activeCloud=settings.activeCloudId??'';
  const theme = pref('theme');
  return `<form id="general-form" class="preferences-form">
    <div class="preferences-page-heading"><h3>${E(t('general'))}</h3></div>
    <section class="preferences-section">
      ${themePicker(theme)}
      <div class="preference general-group">
        <label class="preference-row preference-select">
          <span>${icon('lang',17)}${E(t('language'))}</span>
          <select name="locale">${opts(languages,lang())}</select>
        </label>
        ${check('motion',pref('motion')==='on','motion','motion')}
        <div class="preference-row preference-media">
          <span>${icon('picture',17)}<span class="preference-label"><strong>${E(t('background'))}</strong><small>PNG · JPEG · WebP · GIF · MP4 · WebM / 40 MiB</small></span></span>
          <div class="actions">${btn('background',t('choose'),'files','btn')}${hasBg()?btn('remove-bg',t('remove'),'close','btn'):''}</div>
        </div>
        ${check('sound',pref('sound')==='on','sound','speaker')}
      </div>
    </section>
    <section class="preferences-section">
      <h4>${E(t('preferencesChat'))} · ${E(t(daily?'dailyCore':'workCore'))}</h4>
      <div class="preference general-group">
        ${check('trim',getBoot().settings.trim,'trim','context','trimHelp')}

      </div>
    </section>
    <details class="preferences-section general-connections">
      <summary>${icon('plugin',17)}<span>${E(t('cloudConnections'))}${connections?.platform==='windows'?' · WSL':''} · ${E(t('sandboxMethod'))}</span>${icon('chev',16)}</summary>
      <div class="preference">
        <div data-work-connections aria-live="polite"></div>
        <div class="preference-row connection-section">
          <p class="hint">${E(t(daily?'dailyCore':'workCore'))} · ${E(t('cloudProfileHelp'))}</p>
          ${clouds.length?`<div class="connection-list">${clouds.map(c=>`<div class="connection-item">
            <label class="connection-radio"><input type="radio" name="activeCloudId" value="${E(c.id)}" ${c.id===activeCloud?'checked':''}><span><b>${E(c.name)}</b> <small>${E(c.kind||'custom')} · ${E(c.endpoint)}</small></span></label>
            <button type="button" class="btn subtle" data-act="remove-cloud-conn" data-v="${E(c.id)}">${E(t('remove'))}</button>
          </div>`).join('')}</div>`:`<p class="hint">${E(t('cloudConnEmpty'))}</p>`}
          <div class="connection-add-row">
            <input type="text" id="cloud-conn-name" aria-label="${E(t('cloudConnName'))}" placeholder="${E(t('cloudConnName'))}" maxlength="80">
            <input type="text" id="cloud-conn-endpoint" aria-label="${E(t('cloudConnEndpoint'))}" placeholder="${E(t('cloudConnEndpoint'))}" maxlength="512">
            <select id="cloud-conn-kind" aria-label="${E(t('cloudConnKind'))}">
              <option value="api">API</option>
              <option value="ssh">SSH</option>
              <option value="sync">Sync</option>
              <option value="custom">Custom</option>
            </select>
            <button type="button" class="btn" data-act="add-cloud-conn">${E(t('cloudConnAdd'))}</button>
          </div>
        </div>
      </div>
    </details>
    ${save()}
  </form>`;
}
function skills(){
  const entries = getOver().skills.map(skill => `<li class="skillitem"><span><b>${E(skill.name)}</b>
    ${skill.description ? `<small>${E(skill.description)}</small>` : ''}
    <code>${E(skill.source.startsWith('generated/') ? t('skillGenerated') : skill.source)}</code></span></li>`).join('');
  return `<div class="preferences-page-heading extension-heading"><h3>${E(t('skills'))}</h3>
    <div class="actions">${btn('import-skill',t('importSkill'),'files')}${btn('skill-editor',t('skillEditor'),'plus','btn primary')}</div></div>
    ${entries ? `<ul class="skill-list">${entries}</ul>` : `<p class="plugin-empty">${icon('book',22)}${E(t('noInstalledSkills'))}</p>`}`;
}
function plugins(){
  const entries = getOver().plugins.map(({manifest, enabled}) => `<li class="skillitem plugin-setting">
    <span><b>${E(manifest.name)}</b>
      <small class="plugin-capabilities">${E(pluginLabels(manifest,t))} · ${E(manifest.version)}</small>
      ${manifest.description ? `<small>${E(manifest.description)}</small>` : ''}</span>
    ${btn(enabled?'plugin-disable':'plugin-enable',t(enabled?'pluginDisable':'pluginEnable'),'',enabled?'btn':'btn primary',manifest.id)}
    </li>`).join('');
  return `<div class="preferences-page-heading extension-heading"><h3>${E(t('plugins'))}</h3>
    <div class="actions">${btn('plugin-list',t('pluginManage'),'plugin','btn primary')}</div></div>
    <p class="hint">${E(t('pluginSelectionHelp'))}</p>
    ${entries ? `<ul class="skill-list">${entries}</ul>` : `<p class="plugin-empty">${icon('plugin',22)}${E(t('noPlugins'))}</p>`}`;
}
function sync(){
  const hasSession=Boolean(workspace().view());
  const live=livePanel(remote.connected,remote.liveSupported,liveStatus,threads,hasSession);
  const studioLink=`<a href="${studioOrigin}/account" target="_blank" rel="noopener">${E(t('studioAccount'))}</a>`;
  if(!remote.connected&&recovering)return recoveryForm(draftEmail);
  if(!remote.connected&&remote.pendingEmail)return emailLoginForm(remote.pendingEmail,remote.pendingCodeLength)+live;
  if(!remote.connected)return `<form id="sync-auth"><h3>${t('sync')}</h3><p class="hint">${E(t('studioSignInHelp'))} ${studioLink}</p>
    ${field('email',input('email',draftEmail,'text','inputmode="email" autocomplete="username" required'))}
    ${field('password',input('password','','password','autocomplete="current-password" required maxlength="512"'))}
    <div class="fieldgrid">${field('otp',input('code','','text','autocomplete="one-time-code" inputmode="numeric" maxlength="6"'))}${field('invite',input('invite','','password','autocomplete="off"'))}</div>
    <div class="actions"><button class="btn primary" value="login">${t('login')}</button><button class="btn" value="register">${t('register')}</button>
    ${btn('account-recover',t('accountForgot'),'','textbtn')}</div></form>${live}`;
  const studioAccount=`<p class="hint">${studioLink}</p>`;
  const accountHeading=`<div class="sectitle"><h3>${E(remote.email)}</h3>${btn('logout',t('logout'),'','textbtn')}</div>`;
  if(remote.managed&&!remote.liveSupported)return accountHeading+studioAccount+`<p class="hint">${E(t('studioAccountOnly'))}</p>`;
  return accountHeading+`<p class="hint">${t('syncHelp')}</p>
    ${syncIssue?'<p class="hint" role="status">'+E(syncIssue)+'</p>':''}
    ${live}
    ${remote.accountId&&!remote.managed?`<details class="personal-section"><summary>${E(t('mobileAccess'))}</summary>
      ${field('mobileAddress',input('mobile-url',remote.base+'/mobile/','url','readonly'))}
      ${field('syncAccountId',input('mobile-account',remote.accountId,'text','readonly'))}
      ${daily&&liveStatus.thread?field('syncThreadId',input('mobile-thread',liveStatus.thread,'text','readonly')):''}</details>`:''}
    ${remote.managed?studioAccount:securityPanel(remote,seed)}
    ${subscription?`<section class="personal-section" aria-label="${E(t('syncMembership'))}"><h3>${E(t('syncMembership'))}</h3>
      <p>${E(subscription.membership?.name??t('syncDefaultPlan'))}${subscription.membership?
        ' · '+E(t(subscription.membership.active?'syncPlanUntil':'syncPlanExpired'))+' '+E(new Intl.DateTimeFormat(lang(),{
          dateStyle:'medium',timeStyle:'short',
        }).format(subscription.membership.expires)):''}</p>
      <p class="hint">${E(t('syncBackupLimit'))} · ${subscription.backupLimit}</p></section>`:''}
    ${hasSession?`<div class="actions">${btn('sync-push',t('push'),'sync','btn primary')}</div>`:''}
    <div class="sectitle subsect"><h3>${t('history')}</h3>${ib('sync-refresh',t('refresh'),'refresh')}</div><div class="backups">${backups.map(b=>`<div><span><b>${E(b.title)}</b><small>${date(b.created)}</small></span>${getBoot().project?ib('sync-pull',t('restore'),'down',b.id):''}${ib('sync-remove',t('remove'),'trash',b.id)}</div>`).join('')||'<p class="muted">0</p>'}</div>`;
}
async function updateRemote(current:()=>boolean){
  const session=workspace().view()?.session.id;
  let account=await api<SyncAccountState>('sync/state',{checkSession:true});
  if(!current())return;
  let nextBackups:BackupItem[]=[],nextThreads:SharedConversation[]=[],issue='';
  let nextSubscription:SyncSubscription|undefined;
  if(account.connected&&(!account.managed||account.liveSupported)){
    const [saved,shared,security,billing]=await Promise.allSettled([
      api<{backups:BackupItem[]}>('sync/list',{}),
      account.liveSupported?api<{threads:SharedConversation[]}>('sync/live-list',{}):Promise.resolve({threads:[]}),
      account.security?api<SyncAccountState>('sync/security',{}):Promise.resolve(account),
      api<SyncSubscription|{unsupported:true}>('sync/subscription',{}),
    ]);
    if(!current())return;
    if(saved.status==='fulfilled')nextBackups=saved.value.backups;
    if(shared.status==='fulfilled')nextThreads=shared.value.threads;
    if(security.status==='fulfilled')account=security.value;
    if(billing.status==='fulfilled'&&'backupLimit' in billing.value&&
      Number.isInteger(billing.value.backupLimit)&&(!billing.value.membership||
        typeof billing.value.membership.name==='string'&&Number.isFinite(billing.value.membership.expires)&&
        Math.abs(billing.value.membership.expires)<=8.64e15))nextSubscription=billing.value;
    const problem=[saved,shared,security].find(item=>item.status==='rejected');
    if(problem?.status==='rejected'){
      issue=problem.reason instanceof Error?problem.reason.message:t('error');
      account=await api<SyncAccountState>('sync/state',{});
      if(!current())return;
    }
  }
  const status:LiveStatus=session?await api<LiveStatus>('sync/live-state',{session}):{state:'local',enabled:false};
  if(!current())return;
  remote=account;
  backups=nextBackups;
  threads=nextThreads;
  subscription=nextSubscription;
  syncIssue=issue;
  liveStatus=status;
  if(!remote.connected||remote.totp)seed='';
}
const preferencePages = [
  { id:'general', icon:'sliders', render:general },
  { id:'shortcuts', icon:'keyboard', render:() => '<div data-shortcut-settings></div>' },
  { id:'permissions', icon:'shield', render:() => '<div data-permission-settings></div>' },
  { id:'personalization', icon:'appearance', render:personalization },
  { id:'desktopPet', icon:'pet', render:desktopPetSettings },
  { id:'models', icon:'model', render:models },
  { id:'webSearchTool', icon:'search', render:webSearchSettings },
  { id:'skills', icon:'skill', render:skills, needsProject:true },
  { id:'plugins', icon:'plugin', render:plugins, needsProject:true },
  { id:'runtime', icon:'blocks', render:runtimeSettings, needsProject:true },
  { id:'sync', icon:'sync', render:sync },
];

export async function settings(tab='models',chooseService=false,searchTarget?:string){
  // Only a navigation result may reuse the current form. Account changes and
  // other same-page actions still need to refresh even with a search active.
  if (searchTarget!==undefined && modal.open && modal.dataset.page===tab && !loadingSection) {
    const search=modal.querySelector<HTMLInputElement>('#preferences-search');
    if (search?.value) {
      search.value='';
      search.dispatchEvent(new Event('input'));
      if(searchTarget)revealPreference(modal,searchTarget);
      return;
    }
  }
  if (!preferencePages.some(page => page.id===tab)) tab='general';
  const ticket=++settingsTicket;
  const target=core, project=projectId;
  section=tab;candidate=null;selectedService=chooseService?'':null;
  searchSettings=undefined;
  loadingSection=['sync','personalization','webSearchTool'].includes(tab)||(tab==='desktopPet'&&window.nuvoraWindow?.desktopPetVisible)||
    (tab==='models'&&!modelCatalogLoaded())?tab:'';
  paintSettings();
  const current=()=>ticket===settingsTicket&&target===core&&project===projectId&&modal.open&&modal.dataset.layout==='preferences'&&section===tab;
  if(loadingSection){
    try{
      if(tab==='webSearchTool'){
        const status = await api<SearchSettings>('web-search');
        if (current()) searchSettings = status;
      }
      if(tab==='sync')await updateRemote(current);
      if(tab==='personalization')await readStartup();
      if(tab==='desktopPet')await readDesktopPetVisibility();
      if(tab==='models')await loadCatalog();
    }catch(error){
      if(!current())return;
      loadingSection='';paintSettings();throw error;
    }
    if(!current())return;
    loadingSection='';
    paintSettings();
  }
  if(searchTarget && current())revealPreference(modal,searchTarget);
}
const navGroups = [
  { labelKey: 'preferencesInterface', ids: ['general', 'personalization', 'desktopPet', 'shortcuts'] },
  { labelKey: 'preferencesAI', ids: ['models', 'webSearchTool', 'skills', 'plugins', 'runtime'] },
  { labelKey: 'preferencesAccess', ids: ['permissions', 'sync'] },
];

// Hold only non-secret, user-changed general choices while navigating this
// preferences dialog. Closing, changing project or switching core discards them.
const generalDraft = new Map<string,string|boolean>();
let draftScope='';
function restoreGeneral(container:HTMLElement) {
  for (const el of container.querySelectorAll<HTMLInputElement|HTMLSelectElement>('input[name],select[name]')) {
    const value=generalDraft.get(el.name);
    if (value===undefined) continue;
    if(el instanceof HTMLInputElement && el.type==='checkbox') el.checked=Boolean(value);
    else if(el instanceof HTMLInputElement && el.type==='radio') {
      if (el.value===value) el.checked=true;
    } else if(el instanceof HTMLSelectElement && Array.from(el.options).some(item=>item.value===value)) el.value=String(value);
  }
}

export function paintSettings() {
  const scope=core+'|'+projectId;
  if (!modal.open || modal.dataset.layout!=='preferences' || draftScope!==scope) generalDraft.clear();
  draftScope=scope;
  const samePage=modal.open && modal.dataset.page===section && modal.dataset.layout==='preferences';
  const search=samePage ? modal.querySelector<HTMLInputElement>('#preferences-search')?.value : '';
  const expanded=samePage && modal.querySelector('.general-connections[open]');
  const selected = preferencePages.find(page => page.id===section) ?? preferencePages[0];
  const pageMap = new Map(preferencePages.map(page => [page.id, page]));
  const navigation = navGroups.map(group => {
    const items = group.ids.map(id => pageMap.get(id)).filter((p): p is NonNullable<typeof p> => Boolean(p));
    if (!items.length) return '';
    return `<div class="prefs-nav-group" data-nav-group>${E(t(group.labelKey))}</div>` + items.map(({id,icon:mark}) => `<button type="button" class="preftab${id===section?' active':''}"
      data-act="pref-tab" data-v="${id}" ${id===section?'aria-current="page"':''}>
      ${icon(mark,17)}<span>${E(t(id))}<small hidden></small></span>
    </button>`).join('');
  }).join('');
  const content = loadingSection===section
    ? `<div class="preferences-loading" role="status"><span class="loading-dot"></span>${E(t('processing'))}</div>`
    : selected.needsProject&&!getBoot().project
      ? `<div class="preferences-page-heading"><h3>${E(t(selected.id==='runtime'?'runtimeComponents':selected.id))}</h3></div>
        <p class="hint">${E(t('preferencesProjectNeeded'))}</p>${projectPicker(selected.id)}`
      : selected.render();
  const sidebar = `<aside class="prefs-sidebar">
    <header class="dialoghead preferences-header">
      <div class="preferences-identity">
        <img class="preferences-mark" src="/icon.png" alt="" width="26" height="26">
        <h2 id="preferences-title">${E(t('settings'))}</h2>
        <span class="preference-caption">${E(t(daily?'dailyCore':'workCore'))}</span>
      </div>
      ${ib('close',t('close'),'close','','iconbtn preferences-mobile-close')}
    </header>
    <div class="preferences-search-wrap">
      ${icon('search',15)}
      <input type="search" id="preferences-search" placeholder="${E(t('preferencesSearch'))}" aria-label="${E(t('preferencesSearch'))}" autocomplete="off">
    </div>
    <nav class="prefs-nav" aria-label="${E(t('settings'))}">${navigation}
      <div class="preferences-empty" role="status" hidden>${E(t('preferencesEmpty'))}</div>
    </nav>
  </aside>`;
  dialog(`<div class="prefs">${sidebar}
    <div class="prefpage" aria-busy="${loadingSection===section}">
      <div class="prefpage-topbar">${ib('close',t('close'),'close','','iconbtn prefpage-close')}</div>
      <div class="preferences-content">${content}</div>
    </div></div>`,true,section==='shortcuts'?workspace().mountShortcutSettings:section==='permissions'?workspace().mountPermissionSettings:
    section==='models'?workspace().mountChatGptPlan:undefined);
  const form=modal.querySelector<HTMLFormElement>('#general-form');
  if(form) {
    restoreGeneral(form);
    form.addEventListener('change',event=>{
      const el=event.target;
      if(!(el instanceof HTMLSelectElement || el instanceof HTMLInputElement) ||
          !['locale','theme','motion','sound','trim','activeCloudId','wslDistro','sandboxMode'].includes(el.name)) return;
      generalDraft.set(el.name,el instanceof HTMLInputElement && el.type==='checkbox'?el.checked:el.value);
    });
  }
  const connections=modal.querySelector<HTMLDetailsElement>('.general-connections');
  if (connections) {
    bindWorkConnections(connections);
    if (expanded) connections.open=true;
  }
  bindPreferenceSearch(modal,search);
}
export async function searchPlanSetup() {
  await settings('models',true);
  if (section==='models' && modal.open && modal.dataset.page==='models') selectModelService(chatGptService);
}
export function addProvider(){
  candidate=null;
  selectedService='';
  paintSettings();
  modal.querySelector<HTMLSelectElement>('#model-service')?.focus();
}
export function selectModelService(id:string){
  selectedService=id;
  const service=currentModelService();
  const source=service?.profiles.find(profile=>profile.id===getBoot().settings.active)
    ??service?.profiles.find(profile=>!profile.model)
    ??(service?.profiles.length===1?service.profiles[0]:undefined);
  if(source&&!source.model)candidate={...source};
  else if(service){
    candidate=newModelDraft(source);
    if(!source&&service!==customService) {
      candidate.name=service.name;
      candidate.base=service.connection?.base??'';
      candidate.kind=service.connection?.kind??'compatible';
      candidate.env=officialModelConnections.find(connection=>'catalog:'+connection.id===service.id)?.env??'';
    }
  }else candidate=null;
  paintSettings();
  modal.querySelector<HTMLSelectElement>('#model-service')?.focus();
}
function changeModelInput(form:HTMLFormElement,name:string,value:string|number){
  const field=form.elements.namedItem(name);
  if(field instanceof HTMLInputElement)field.value=String(value);
}
export function selectServiceModel(value:string){
  const service=currentModelService();
  const form=modal.querySelector<HTMLFormElement>('#model-form');
  if(!service||!form||!value)return;
  if(value.startsWith('saved:')){
    const source=service.profiles.find(profile=>profile.id===value.slice(6));
    if(source){
      const discovery=discoveries.get(form);
      candidate={...source};
      if(discovery?.base===source.base && discovery.kind===source.kind && Object.hasOwn(discovery.levels,source.model))
        candidate.supportedEfforts=discovery.levels[source.model];
      paintSettings();
      modal.querySelector<HTMLSelectElement>('#service-model')?.focus();
    }
    return;
  }
  if(value!=='manual'&&!value.startsWith('model:'))return;
  const id=value==='manual'?'':value.slice(6);
  const model=service.models.find(option=>option.id===id);
  const current=candidate??provider();
  const input=form.querySelector<HTMLInputElement>('#model-id')!;
  if(input.value!==id){
    const saved=service.profiles.find(profile=>profile.id===current.id);
    if(saved?.model){
      candidate=newModelDraft(saved);
      changeModelInput(form,'id',candidate.id);
      input.required=true;
      const remember=form.elements.namedItem('rememberKey');
      if(remember instanceof HTMLInputElement)remember.checked=false;
    }
    input.value=id;
    updateModelEfforts(form);
    const context=model?.context&&model.context>=1024?Math.min(model.context,2_000_000):32768;
    changeModelInput(form,'context',context);
    changeModelInput(form,'inputRate',model?.rates?.[0]??0);
    changeModelInput(form,'outputRate',model?.rates?.[1]??0);
    const preset=form.querySelector<HTMLSelectElement>('#context-preset')!;
    preset.value=contextPresets.some(([size])=>size===String(context))?String(context):'';
    const fields=new FormData(form);
    const priced=Boolean(model?.rates)&&fields.get('base')===service.connection?.base&&fields.get('kind')===service.connection?.kind;
    form.dataset.pricedModel=priced?id:'';
    form.dataset.pricedBase=priced?String(fields.get('base')):'';
    form.dataset.pricedKind=priced?String(fields.get('kind')):'';
    form.querySelector<HTMLElement>('[data-model-rates]')!.hidden=!priced;
  }
  if(value==='manual')input.focus();
}
export function providerForm(){
  const form=document.querySelector<HTMLFormElement>('#model-form')!;const f=new FormData(form);const v=Object.fromEntries(f);
  const ratesKnown=v.model===form.dataset.pricedModel&&v.base===form.dataset.pricedBase&&v.kind===form.dataset.pricedKind;
  let copyKeyFrom:string|undefined;
  if(candidate?.id===v.id&&candidate.copiedFrom){
    const matches=candidate.base===v.base&&candidate.kind===v.kind;
    if(!matches&&candidate.env===v.env) v.env='';
    if(!v.key&&matches)copyKeyFrom=modelKeySource({...candidate,env:String(v.env)},getBoot().settings.providers);
  }
  return {provider:{id:v.id,name:v.name,base:v.base,kind:v.kind,model:v.model,env:v.env,context:Number(v.context),contextLimit:f.has('contextLimit'),inputRate:Number(v.inputRate),outputRate:Number(v.outputRate),
      effort:v.effort??'default',supportedEfforts:formModel(form).supportedEfforts,promptCache:(v.kind==='anthropic'||v.kind==='compatible')&&f.has('promptCache'),...(ratesKnown?{ratesKnown:true}:{})},...(v.key?{key:v.key}:{}),
      ...(copyKeyFrom?{copyKeyFrom}:{}),
      ...(getBoot().modelKeyStorage?{rememberKey:f.has('rememberKey')}:{})};
}
export async function discover(){
  const form=modal.querySelector<HTMLFormElement>('#model-form')!;
  const service=currentModelService();
  if(!service)return;
  const connection=(request:ReturnType<typeof providerForm>)=>{
    const {base,kind,env}=request.provider;
    return JSON.stringify([base,kind,env,request.key,request.copyKeyFrom]);
  };
  const request=providerForm();
  const data=await api<{models:string[];supportedEfforts?:ModelLevels}>('models',request);
  if(!form.isConnected||!modal.open||connection(request)!==connection(providerForm()))return;
  discoveries.set(form,{base:String(request.provider.base),kind:String(request.provider.kind),levels:data.supportedEfforts??{}});
  updateModelEfforts(form);
  const draft=candidate??provider();
  const model=String(new FormData(form).get('model')??'');
  form.querySelector<HTMLSelectElement>('#service-model')!.innerHTML=modelChoices(service,{...draft,model},data.models);
  fitSelects(form);
  form.querySelector('#model-discovery-count')!.textContent=t('discoveredModels')+' · '+count(data.models.length);
}
export async function startTotp(){
  seed=(await api<{secret:string}>('sync/totp-start',{locale:lang()})).secret;
  if(modal.open&&section==='sync')paintSettings();
}
function projectPicker(returnTo=''){
  const boot=getBoot();
  const choose=boot.nativePicker
    ? btn('project-pick',t('pickProject'),'folder','btn primary',returnTo)
    : `<form id="project-form" data-return-to="${E(returnTo)}">${field('root',input('root','','text','required '+(returnTo?'':'autofocus ')+'placeholder="'+E(boot.project?.root??'')+'"'))}<button class="btn primary">${E(t('open'))}</button></form>`;
  return choose+(boot.projects.length?`<h3 class="subsect">${E(t('recent'))}</h3><div class="recent" data-return-to="${E(returnTo)}">
    ${boot.projects.map(p=>btn('project-existing',p.root,'folder','recentrow',p.root)).join('')}</div>`:'');
}
export function dialogProject(returnTo=''){
  dialog(titlebar(t('pickProject'))+projectPicker(returnTo));
}
export function renameSession(){
  const {title,main,id}=getView().session;
  dialog(titlebar(t('sessionRename'))+`<form id="rename-session" data-session="${E(id)}" data-original="${E(JSON.stringify(title))}">
    ${field('sessionName',input('title',title,'text','required autofocus maxlength="120" placeholder="'+E(sessionName({title:'',main}))+'"'))}
    ${save()}</form>`);
}
export function confirmDialog(action:string,title:string,detail:string,value=''){
  dialog(titlebar(title)+`<p class="confirm-detail">${E(detail)}</p><div class="dialogactions">${btn('close',t('cancel'),'','btn')}${btn(action,t('confirm'),'check','btn primary',value)}</div>`);
}
export async function pickFile(accept:string,multiple=false):Promise<File[]>{
  return new Promise(resolve=>{const e=document.createElement('input');e.type='file';e.accept=accept;e.multiple=multiple;e.onchange=()=>resolve(Array.from(e.files??[]));e.oncancel=()=>resolve([]);e.click();});
}
export function modalError(message:string){if(!modal.open){toast(message);return;}let el=document.getElementById('form-error');
  if(!el){el=document.createElement('p');el.id='form-error';el.className='formerror';el.setAttribute('role','alert');(document.querySelector('#modal .prefpage')||document.getElementById('modal-body'))!.append(el);}
  el.textContent=message;el.scrollIntoView({block:'nearest'});
}
