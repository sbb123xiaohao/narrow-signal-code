import { workspace } from './state.js';
import { mediaSlots, personalAsset, pref } from './appearance.js';
import { t } from './i18n.js';
import { E, api, btn, icon, opts } from './ui.js';
import type { LoginStartupStatus } from '../shared/contracts.js';
import {readRelease,releasePanel} from './updates.js';
import type {} from '../shared/window-controller.js';
import { floatingPetChanged, petPreview, syncDesktopCompanion } from './companion.js';

let startup:LoginStartupStatus={supported:false,enabled:false};
let scheduler:LoginStartupStatus={supported:false,enabled:false};
let desktopPetVisible = false;
export function updateDesktopPetVisibility(visible: boolean) {
  desktopPetVisible = visible;
  floatingPetChanged(visible);
  const toggle = document.querySelector<HTMLInputElement>('[data-act="personal-desktop-pet"]');
  if (toggle) toggle.checked = visible;
}
export async function readStartup() {
  const unavailable=()=>({supported:false,enabled:false});
  [startup,scheduler]=await Promise.all([
    api<LoginStartupStatus>('desktop/startup').catch(unavailable),
    api<LoginStartupStatus>('desktop/scheduler').catch(unavailable),
    readRelease(),
  ]);
}
export async function readDesktopPetVisibility() {
  const visible = await window.nuvoraWindow?.desktopPetVisible?.().catch(() => desktopPetVisible);
  if (visible !== undefined) updateDesktopPetVisibility(visible);
}
export async function setDesktopPetVisible(visible: boolean) {
  if (visible) await syncDesktopCompanion();
  const update = window.nuvoraWindow?.desktopPetVisible;
  if (update) updateDesktopPetVisibility(await update(visible));
}
export async function setStartup(enabled:boolean) {
  startup=await api<LoginStartupStatus>('desktop/startup',{enabled});
}
export async function setBackgroundScheduler(enabled:boolean) {
  scheduler=await api<LoginStartupStatus>('desktop/scheduler',{enabled});
}

function toggle(label:string,enabled:boolean,action:string,value='',symbol='',hint='') {
  return `<label class="preference-row preference-switch">
    <span>${symbol?icon(symbol,17):''}<span class="preference-label">${E(t(label))}
      ${hint?`<small>${E(t(hint))}</small>`:''}</span></span>
    <input type="checkbox" role="switch" data-act="${action}" data-v="${value}" ${enabled?'checked':''}></label>`;
}

function introPicker() {
  const media=personalAsset('intro'), rule=mediaSlots.intro;
  return `<div class="preference-media preference-row">
    <span>${icon('picture',17)}<span class="preference-label"><strong>${E(t('introVisual'))}</strong>
      <small>${E(media?.name||rule.format+' / '+rule.limit+' MiB')}</small></span></span>
    <div class="actions">
      ${btn('intro-preview',t('introPreview'),'play')}
      ${btn('personal-upload',t('choose'),'folder','btn','intro')}
      ${media?btn('personal-remove',t('remove'),'close','btn','intro'):''}
    </div>
  </div>`;
}

export function personalization() {
  return `<div class="personal-settings personal-preferences">
    <div class="preferences-page-heading"><h3>${E(t('personalization'))}</h3></div>
    <section class="preferences-section" aria-labelledby="startup-heading">
      <h4 id="startup-heading">${E(t('startupAndReminders'))}</h4>
      <div class="general-group">
        ${startup.supported?`<div id="login-settings">
          ${toggle('loginStartup',startup.enabled,'login-startup','','power')}
          ${startup.needsUpdate?`<div class="personal-repair"><p class="hint">${E(t('startupPathChanged'))}</p>${btn('update-startup',t('startupUpdatePath'),'refresh')}</div>`:''}
        </div>`:''}
        ${scheduler.supported||scheduler.enabled?`<div id="background-scheduler">
          ${toggle('backgroundScheduler',scheduler.enabled,'background-scheduler','','clock','backgroundSchedulerHelp')}
          ${scheduler.needsUpdate?`<div class="personal-repair"><p class="hint">${E(t('backgroundSchedulerRepair'))}</p>${btn('repair-scheduler',t('refresh'),'refresh')}</div>`:''}
        </div>`:''}
        <div class="preference-row"><span>${icon('bell',17)}${E(t('reminders'))}</span>${btn('reminders',t('manageReminders'),'chev')}</div>
      </div>
    </section>
    <section class="preferences-section" aria-labelledby="intro-heading">
      <h4 id="intro-heading">${E(t('introSettings'))}</h4>
      <div class="general-group">
        ${toggle('startupIntro',pref('intro')==='on','personal-toggle','intro','motion')}
        ${window.nuvoraWindow?.introFullscreen ? toggle('introFullscreen',pref('introFullscreen')==='on','personal-toggle','introFullscreen','display') : ''}
        ${introPicker()}
        ${toggle('startupGreeting',pref('greeting')==='on','personal-toggle','greeting','appearance')}
      </div>
    </section>
    <section class="preferences-section" aria-labelledby="reply-heading">
      <h4 id="reply-heading">${E(t('component.generation'))}</h4>
      <div class="general-group">
        ${toggle('replyPhrases',pref('replyPhrases')==='on','personal-toggle','replyPhrases','chat','replyPhrasesHelp')}
      </div>
    </section>
    ${releasePanel()}
  </div>`;
}

export function desktopPetSettings() {
  const overview = workspace().overview();
  const catalog = workspace().boot()?.pets;
  const sources: string[][] = [
    [':builtin', t('petBuiltin')],
    ...(catalog?.choices.map(pet => [pet.key, pet.name]) ?? []),
  ];
  const hasExample = overview?.plugins.some(plugin => plugin.manifest.id === 'pocket-cat');
  return `<div class="personal-settings personal-preferences pet-settings">
    <div class="preferences-page-heading"><h3>${E(t('desktopPet'))}</h3></div>
    <section class="preferences-section" aria-label="${E(t('petPreview'))}">
      ${petPreview()}
      <div class="general-group">
        <label class="preference-row preference-select pet-source"><span>${icon('pet',17)}${E(t('petSource'))}</span>
          ${sources.length > 1 ? `<select id="pet-source">${opts(sources, catalog?.selected?.key ?? ':builtin')}</select>` :
            `<span id="pet-source" class="pet-source-name" tabindex="-1">${E(t('petBuiltin'))}</span>`}
        </label>
        <label class="preference-row preference-select pet-source"><span>${icon('clock',17)}${E(t('petFrequency'))}</span>
          <select id="pet-frequency">${opts([['occasionally', t('petOccasional')], ['rarely', t('petRare')], ['off', t('petOff')]], pref('petFrequency'))}</select>
        </label>
        ${toggle('petFollow',pref('petFollow')==='on','personal-toggle','petFollow','motion')}
      </div>
    </section>
    <section class="preferences-section" aria-labelledby="pet-display">
      <h4 id="pet-display">${E(t('petDisplay'))}</h4>
      <div class="general-group">
        ${toggle('pet',pref('pet')==='on','personal-toggle','pet','chat')}
        ${window.nuvoraWindow?.desktopPetVisible ? toggle('desktopPetShow',desktopPetVisible,'personal-desktop-pet','','display','desktopPetHelp') : ''}
      </div>
    </section>
    <div class="pet-plugin-help"><p class="hint">${E(t('petPluginHelp'))}</p>
      ${overview && !hasExample ? btn('plugin-pet-example', t('petExample'), 'pet') : ''}
      ${overview ? btn('plugin-list', t('pluginManage'), 'plugin') : ''}</div>
  </div>`;
}
