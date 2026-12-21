import { appearanceProfile, asset, motionAllowed, pref } from './appearance.js';
import type { DesktopPetAppearance } from '../shared/desktop-pet.js';
import { isGesture, petGestures, petStates, type PetGesture } from '../shared/pet-animation.js';
import { petActivity, petFrequency } from '../shared/pet-activity.js';
import { configureAvatar } from './pet-avatar.js';
import { t } from './i18n.js';
import { btn, dialog, E, titlebar } from './ui.js';

const companionName = () => appearanceProfile()?.pet?.name?.trim() || t('workspacePet');
const actions = { hello:'petHello', stretch:'petStretch', rest:'petRest' } as const;
const labels = { idle:'petIdle', thinking:'petThinking', done:'petDone', error:'petError',
  pat:'petPat', stroke:'petStroke', hold:'petHold', ...actions };
const replies = {pat:'petPatReply', stroke:'petStrokeReply', hold:'petHoldReply'};
const previewGroups = [petStates.slice(0, 4), petStates.slice(4), petGestures];
const player = petActivity(() => { void syncDesktopCompanion().catch(() => {}); });
let floating = false;

export function floatingPetChanged(visible: boolean) {
  if (floating === visible) return;
  floating = visible;
  void syncDesktopCompanion().catch(() => {});
}

export function companionButton() {
  const name = E(companionName());
  return pref('pet') === 'on'
    ? `<button type="button" class="pet-button" data-act="companion" aria-label="${name}" title="${name}"><signal-pet aria-hidden="true"></signal-pet></button>` : '';
}

export function petPreview() {
  return `<div class="pet-preview">
    <div class="pet-preview-stage"><signal-pet interactive data-preview="idle"></signal-pet><strong>${E(companionName())}</strong>
      <small aria-live="polite" id="pet-preview-reply">${E(t('petTouchTip'))}</small></div>
    <div class="pet-preview-controls" role="group" aria-label="${E(t('petPreview'))}">
      <strong>${E(t('petPreview'))}</strong>
      ${previewGroups.map(states => `<div>${states.map(state =>
        `<button type="button" class="btn" data-act="pet-preview" data-v="${state}" aria-pressed="${state === 'idle'}">${E(t(labels[state]))}</button>`).join('')}</div>`).join('')}
    </div>
  </div>`;
}

export function previewPetAction(value: string) {
  const preview = document.querySelector<HTMLElement>('.pet-preview signal-pet');
  if (!preview || (!isGesture(value) && !petStates.some(state => state === value))) return;
  preview.dataset.preview = value;
  const reply = document.getElementById('pet-preview-reply');
  if (reply) reply.textContent = isGesture(value)
    ? appearanceProfile()?.pet?.interactions?.[value]?.messages?.[0] ?? t(replies[value])
    : t('petTouchTip');
  for (const button of document.querySelectorAll<HTMLElement>('[data-act="pet-preview"]')) {
    button.setAttribute('aria-pressed', String(button.dataset.v === value));
  }
}

export function connectPet() {
  function touch(event: Event) {
    const gesture = (event as CustomEvent).detail;
    if (!isGesture(gesture) || !(event.target instanceof Element)) return;
    if (event.target.closest('.pet-preview')) previewPetAction(gesture);
    else player.interact(gesture);
  }
  document.addEventListener('pet-touch', touch);
  const stop = window.nuvoraWindow?.observePetTouch?.(gesture => {
    if (isGesture(gesture)) player.interact(gesture);
  });
  return () => {
    document.removeEventListener('pet-touch', touch);
    stop?.();
    player.dispose();
  };
}

export function generationPetState(state: 'idle' | 'thinking' | 'done' | 'error') {
  if (pref('petFollow') === 'on') player.generation(state);
}

export function companionAction(action:string) {
  if (action==='hello' || action==='stretch' || action==='rest') player.manual(action);
}

function replyFor(gesture: PetGesture) {
  return player.message || t(replies[gesture]);
}

function updateDialog() {
  const caption = document.getElementById('companion-status');
  if (!caption) return;
  const state = player.state;
  caption.textContent = isGesture(state) ? replyFor(state) : player.resting ? t('petResting') :
    state === 'stretch' ? t('petStretched') : state === 'hello' ? t('petHelloReply') : t('petTouchTip');
  const rest = document.querySelector<HTMLButtonElement>('[data-v="rest"][data-act="companion-action"]');
  if (rest) {
    rest.setAttribute('aria-pressed',String(player.resting));
    rest.textContent = t(player.resting ? 'petWake' : 'petRest');
  }
}

export function showCompanion() {
  const profile = appearanceProfile()?.pet;
  dialog(titlebar(companionName())+`<div class="companion-body">
    <div class="companion-portrait" style="--companion-size:${profile?.size ?? 128}px"><signal-pet interactive></signal-pet></div>
    <p id="companion-status" aria-live="polite"></p>
    <div class="actions companion-actions">${Object.entries(actions).map(([action,label])=>
      `<button type="button" class="btn" data-act="companion-action" data-v="${action}">${E(t(label))}</button>`).join('')}</div>
    ${btn('companion-chat',t('chatWithPet'),'chat','btn primary')}
  </div>`);
  updateDialog();
}

let sent: { key: string; image?: Blob } | undefined;
let revision = 0;
export async function syncDesktopCompanion() {
  const publish = window.nuvoraWindow?.desktopPetAppearance;
  const profile = appearanceProfile()?.pet;
  const media = asset('pet'), image = media?.blob;
  const motion = motionAllowed() && profile?.motion !== 'still';
  const frequency = motion ? petFrequency(pref('petFrequency')) : 'off';
  const source = JSON.stringify([profile, media?.url]);
  player.configure(profile ?? {}, source, floating || pref('pet') === 'on' ? frequency : 'off');
  updateDialog();
  const appearance: DesktopPetAppearance = {
    name: companionName(), chat: t('chatWithPet'), hide: t('desktopPetHide'), quit: t('desktopPetQuit'),
    color: profile?.color ?? defaultPetColor(), size: profile?.size ?? 120, motion, frequency,
    state: player.state, resting: player.resting, activeIdle: player.activeIdle, patLabel: t('petPat'),
    message: isGesture(player.state) ? replyFor(player.state) : '',
    sheet: profile?.sheet, actions: profile?.actions, head: profile?.head, interactions: profile?.interactions,
  };
  const key = JSON.stringify(appearance);
  const current = ++revision;
  if (sent?.key === key && sent.image === image) return;
  configureAvatar({...appearance, color: profile?.color, url: media?.url});
  if (publish && image) {
    try { appearance.image = {type: image.type, bytes: await image.arrayBuffer()}; }
    catch { return; }
  }
  if (current !== revision) return;
  publish?.(appearance);
  sent = {key, image};
}
function defaultPetColor() {
  return getComputedStyle(document.documentElement).getPropertyValue('--pet-body').trim() || '#779078';
}
