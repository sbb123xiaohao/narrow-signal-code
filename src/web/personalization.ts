import { workspace } from './state.js';
import { mediaSlots, personalAsset, petPlugins, petSourceKey, pref } from './appearance.js';
import type { MediaSlot } from './appearance.js';
import { t } from './i18n.js';
import { E, api, btn, core, opts, projectId } from './ui.js';
import type { LoginStartupStatus } from '../shared/contracts.js';
import {readRelease,releasePanel} from './updates.js';
import type {} from '../shared/window-controller.js';
import { petPreview, syncDesktopCompanion } from './companion.js';

let startup:LoginStartupStatus={supported:false,enabled:false};
let scheduler:LoginStartupStatus={supported:false,enabled:false};
let desktopPetVisible = false;
export function updateDesktopPetVisibility(visible: boolean) {
  desktopPetVisible = visible;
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

function toggle(label:string,enabled:boolean,action:string,value='') {
  return `<label class="preference-row preference-switch"><span>${E(t(label))}</span>
    <input type="checkbox" role="switch" data-act="${action}" data-v="${value}" ${enabled?'checked':''}></label>`;
}
function picker(slot:MediaSlot,label:string) {
  const media=personalAsset(slot), rule=mediaSlots[slot];
  return `<div class="personal-media preference-row">
    <div><strong>${t(label)}</strong><small>${E(media?.name||rule.format+' / '+rule.limit+' MiB')}</small></div>
    <div class="actions">${btn('personal-upload',t('choose'),'files','btn',slot)}${media?btn('personal-remove',t('remove'),'close','btn',slot):''}</div>
  </div>`;
}
export function personalization() {
  return `<div class="personal-settings"><h3>${t('personalization')}</h3>
    ${startup.supported?`<div class="personal-section" id="login-settings">
      ${toggle('loginStartup',startup.enabled,'login-startup')}
      ${startup.needsUpdate?`<p class="hint">${t('startupPathChanged')}</p>${btn('update-startup',t('startupUpdatePath'),'refresh')}`:''}
    </div>`:''}
    ${scheduler.supported||scheduler.enabled?`<section class="personal-section" id="background-scheduler">
      ${toggle('backgroundScheduler',scheduler.enabled,'background-scheduler')}
      <p class="hint">${E(t('backgroundSchedulerHelp'))}</p>
      ${scheduler.needsUpdate?`<p class="hint">${E(t('backgroundSchedulerRepair'))}</p>${btn('repair-scheduler',t('refresh'),'refresh')}`:''}
    </section>`:''}
    <div class="preference-row"><span>${E(t('reminders'))}</span>${btn('reminders',t('manageReminders'),'clock','btn')}</div>
    <section class="personal-section" aria-label="${t('startupIntro')}">
      ${toggle('startupIntro',pref('intro')==='on','personal-toggle','intro')}
      ${window.nuvoraWindow?.introFullscreen ? toggle('introFullscreen',pref('introFullscreen')==='on','personal-toggle','introFullscreen') : ''}
      ${picker('intro','introVisual')}
      ${btn('intro-preview',t('introPreview'),'arrow')}
      ${toggle('startupGreeting',pref('greeting')==='on','personal-toggle','greeting')}
    </section>
    ${releasePanel()}
  </div>`;
}

export function desktopPetSettings() {
  const overview = workspace().overview();
  const pets = petPlugins(overview);
  const sources: string[][] = [
    ['', t('petFollowTheme')], [':builtin', t('petBuiltin')],
    ...pets.map(plugin => [plugin.id, plugin.name]),
  ];
  const hasExample = overview?.plugins.some(plugin => plugin.manifest.id === 'pocket-cat');
  return `<div class="personal-settings"><h3>${E(t('desktopPet'))}</h3>
    <section class="preference" aria-label="${E(t('desktopPet'))}">
      ${petPreview()}
      ${overview && pets.length ? `<label class="preference-row pet-source"><span>${E(t('petSource'))}</span>
        <select id="pet-source">${opts(sources, pref(petSourceKey(core, projectId)))}</select></label>` : ''}
      <label class="preference-row pet-source"><span>${E(t('petFrequency'))}</span>
        <select id="pet-frequency">${opts([['occasionally', t('petOccasional')], ['rarely', t('petRare')], ['off', t('petOff')]], pref('petFrequency'))}</select>
      </label>
      ${toggle('petFollow',pref('petFollow')==='on','personal-toggle','petFollow')}
      ${toggle('pet',pref('pet')==='on','personal-toggle','pet')}
      ${window.nuvoraWindow?.desktopPetVisible ? `${toggle('desktopPetShow',desktopPetVisible,'personal-desktop-pet')}<p class="hint">${E(t('desktopPetHelp'))}</p>` : ''}
      <div class="pet-plugin-help"><p class="hint">${E(t('petPluginHelp'))}</p>
        ${overview && !hasExample ? btn('plugin-pet-example', t('petExample'), 'pet') : ''}
        ${overview ? btn('plugin-list', t('pluginManage'), 'plugin') : ''}</div>
    </section>
  </div>`;
}
