import { pluginLabels } from '../shared/plugin-labels.js';
import { runtimeSettings } from './runtime-settings.js';
import { themePicker } from './theme-picker.js';
import {t,lang,languages} from './i18n.js';
import {E,api,btn,core,count,daily,date,dialog,ib,icon,modal,opts,projectId,titlebar,toast,sessionName} from './ui.js';
import {getBoot,getOver,getView,provider,workspace,type WorkspaceBoot} from './state.js';
import {modelKeySource,modelProfileLabel,newModelDraft,type ModelDraft} from './model-drafts.js';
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
let otherWorkBoot:WorkspaceBoot|undefined;
let workConnections:ConnectionsSnapshot|undefined;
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
const check=(name:string,yes:boolean,label:string)=>`<label class="preference-row preference-switch">
  <span>${E(t(label))}</span><input name="${E(name)}" type="checkbox" role="switch" ${yes?'checked':''}>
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
        <h4>${E(t('preferencesGeneration'))}</h4>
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
    <span class="preference-label"><strong>${E(t('wslDistributions'))}</strong><small>${E(t('workCore'))} · 日常核心不使用此项</small></span>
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
  workConnections=connections;
  const selection=row.querySelector<HTMLSelectElement>('select[name="wslDistro"]')?.value;
  const focused=document.activeElement===button;
  row.innerHTML=wslConnectionFields(connections,selection);
  if(focused)row.querySelector<HTMLElement>(`[data-act="${button?.dataset.act}"]`)?.focus();
  return true;
}

function general(){
  const workBoot = core==='work'?getBoot():otherWorkBoot;
  const connections = workConnections??workBoot?.connections;
  const sandbox = workBoot?.restrictedCommands;
  const theme = pref('theme');
  return `<form id="general-form" class="preferences-form">
    <div class="preferences-page-heading"><h3>${E(t('general'))}</h3></div>
    <div class="preference">
      <label class="preference-row preference-select">
        <span>${icon('lang',17)}${E(t('language'))}</span>
        <select name="locale">${opts(languages,lang())}</select>
      </label>
    </div>
    <section class="preferences-section">
      ${themePicker(theme)}
      <div class="preference">
        ${check('motion',pref('motion')==='on','motion')}
        <div class="preference-row preference-media">
          <span><strong>${E(t('background'))}</strong><small>PNG · JPEG · WebP · GIF · MP4 · WebM / 40 MiB</small></span>
          <div class="actions">${btn('background',t('choose'),'files','btn')}${hasBg()?btn('remove-bg',t('remove'),'close','btn'):''}</div>
        </div>
        ${check('sound',pref('sound')==='on','sound')}
      </div>
    </section>
    <section class="preferences-section">
      <h4>${E(t('preferencesGeneration'))}</h4>
      <div class="preference">
        ${check('trim',getBoot().settings.trim,'trim')}
        ${getBoot().webSearchAvailable?'':`<p class="hint">${E(t('webSearchSetup'))}</p>`}
      </div>
    </section>
    ${(()=>{
      const clouds=getBoot().settings.cloudConnections??[];
      const activeCloud=getBoot().settings.activeCloudId??'';
      return `<section class="preferences-section">
      <h4>${E(t('otherConnections'))}</h4>
      <div class="preference">
        ${connections?.platform==='windows'?`<div class="preference-row connection-section" data-wsl-settings>${wslConnectionFields(connections)}</div>` : ''}
        <div class="preference-row connection-section">
          <div class="connection-header">
            <span><strong>${E(t('cloudConnections'))}</strong></span>
          </div>
          <p class="hint">${E(t('cloudProfileHelp'))}</p>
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
        ${workBoot&&sandbox?.platform==='windows'?`<label class="preference-row preference-select">
          <span class="preference-label"><strong>${E(t('sandboxWindowsMethod'))}</strong><small>${E(t('sandboxWindowsHelp'))}（仅${E(t('workCore'))}生效）</small></span>
          <select name="sandboxMode">${opts(sandboxModes.map(mode=>[mode,sandboxModeLabel(mode)]),workBoot.settings.sandboxMode??'auto')}</select>
        </label>`:''}
        ${sandbox?`<p class="hint preference-row" data-sandbox-status role="status">${E(sandboxSummary(sandbox))}</p>`:''}
      </div>
    </section>`;
    })()}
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
  const entries = getOver().plugins.map(({manifest, enabled}) => `<li class="skillitem"><span><b>${E(manifest.name)}</b>
    <code>${E(manifest.id)} · ${E(manifest.version)}</code><small class="plugin-capabilities">${E(pluginLabels(manifest,t))}</small></span><small class="plugin-status ${enabled?'on':''}">${E(t(enabled?'pluginEnabled':'pluginDisabled'))}</small></li>`).join('');
  return `<div class="preferences-page-heading extension-heading"><h3>${E(t('plugins'))}</h3>
    <div class="actions">${btn('plugin-list',t('pluginManage'),'plugin','btn primary')}</div></div>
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
  { id:'permissions', icon:'settings', render:() => '<div data-permission-settings></div>' },
  { id:'personalization', icon:'appearance', render:personalization },
  { id:'desktopPet', icon:'pet', render:desktopPetSettings },
  { id:'models', icon:'model', render:models },
  { id:'skills', icon:'skill', render:skills, needsProject:true },
  { id:'plugins', icon:'plugin', render:plugins, needsProject:true },
  { id:'runtime', icon:'sliders', render:runtimeSettings, needsProject:true },
  { id:'sync', icon:'sync', render:sync },
];

export async function settings(tab='models',chooseService=false){
  if (!preferencePages.some(page => page.id===tab)) tab='general';
  const ticket=++settingsTicket;
  const target=core, project=projectId;
  section=tab;candidate=null;selectedService=chooseService?'':null;
  otherWorkBoot=undefined;
  workConnections=undefined;
  const needsWorkBoot=tab==='general'&&target==='daily';
  const needsWsl=tab==='general'&&target==='work'&&getBoot().connections?.platform==='windows';
  loadingSection=['sync','personalization'].includes(tab)||(tab==='desktopPet'&&window.nuvoraWindow?.desktopPetVisible)||
    (tab==='models'&&!modelCatalogLoaded())||needsWorkBoot||needsWsl?tab:'';
  paintSettings();
  const current=()=>ticket===settingsTicket&&target===core&&project===projectId&&modal.open&&modal.dataset.layout==='preferences'&&section===tab;
  if(loadingSection){
    try{
      if(needsWorkBoot){
        const boot=await api<WorkspaceBoot>('bootstrap',undefined,'work');
        if(current())otherWorkBoot=boot;
      }
      if(needsWsl){
        const connections=await api<ConnectionsSnapshot>('connections',undefined,'work');
        if(current())workConnections=connections;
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
  if(tab==='general'){
    const row=modal.querySelector<HTMLElement>('[data-sandbox-status]');
    if(row){
      void api<IsolationBackendStatus>('sandbox/status',undefined,'work').then(status=>{
        if(current()&&row.isConnected)row.textContent=sandboxSummary(status);
      }).catch(()=>{});
    }
  }
}
const navGroups = [
  { labelKey: 'general', ids: ['general', 'personalization', 'desktopPet', 'shortcuts'] },
  { labelKey: 'models', ids: ['models'] },
  { labelKey: 'extensions', ids: ['skills', 'plugins', 'runtime'] },
  { labelKey: 'permissions', ids: ['permissions', 'sync'] },
];

export function paintSettings() {
  const selected = preferencePages.find(page => page.id===section) ?? preferencePages[0];
  const pageMap = new Map(preferencePages.map(page => [page.id, page]));
  const navigation = navGroups.map(group => {
    const items = group.ids.map(id => pageMap.get(id)).filter((p): p is NonNullable<typeof p> => Boolean(p));
    if (!items.length) return '';
    return `<div class="prefs-nav-group" data-nav-group>${E(t(group.labelKey))}</div>` + items.map(({id,icon:mark}) => `<button type="button" class="preftab${id===section?' active':''}"
      data-act="pref-tab" data-v="${id}" ${id===section?'aria-current="page"':''}>
      ${icon(mark,16)}<span>${E(t(id))}</span>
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
        <span class="preferences-mark" aria-hidden="true">${icon('dualTrack',19)}</span>
        <h2 id="preferences-title">${E(t('settings'))}</h2>
      </div>
      ${ib('close',t('close'),'close','','iconbtn preferences-mobile-close')}
    </header>
    <div class="preferences-search-wrap">
      ${icon('search',15)}
      <input type="search" id="preferences-search" placeholder="${E(t('preferencesSearch'))}" aria-label="${E(t('preferencesSearch'))}" autocomplete="off">
    </div>
    <nav class="prefs-nav" aria-label="${E(t('settings'))}">${navigation}</nav>
  </aside>`;
  dialog(`<div class="prefs">${sidebar}
    <div class="prefpage" aria-busy="${loadingSection===section}">
      <div class="prefpage-topbar">${ib('close',t('close'),'close','','iconbtn prefpage-close')}</div>
      <div class="preferences-content">${content}</div>
    </div></div>`,true,section==='shortcuts'?workspace().mountShortcutSettings:section==='permissions'?workspace().mountPermissionSettings:
    section==='models'?workspace().mountChatGptPlan:undefined);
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
  const {title,main}=getView().session;
  dialog(titlebar(t('sessionRename'))+`<form id="rename-session">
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
