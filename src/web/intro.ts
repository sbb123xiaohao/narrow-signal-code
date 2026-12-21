import { launchGreetingKey } from '../shared/launch-greeting.js';
import { appearanceProfile, asset, foreground, motionAllowed, pref } from './appearance.js';
import { t } from './i18n.js';
import { showDialog } from './modal-focus.js';
import type {} from '../shared/window-controller.js';

const launchMarker='nuvora.launch-presented';
let presented=false;
function alreadyPresented() {
  if (presented) return true;
  try { return !!sessionStorage.getItem(launchMarker); }
  catch { return false; }
}
const builtInDuration=1400;
export function initialGreeting() {
  if (pref('greeting') !== 'on' || alreadyPresented() ||
      new URLSearchParams(location.search).get('companion') === '1') return '';
  return launchGreetingKey(new Date().getHours());
}

export async function showIntro(preview=false) {
  const profile = appearanceProfile()?.intro;
  const visual=asset('intro');
  const isVideo=visual?.type.startsWith('video/');
  if(!preview&&!motionAllowed())return;
  if(document.querySelector('.startup-intro'))return;
  // No branded splash or blocking timer on the default launch path.
  if (!visual && !profile?.label) {
    const surface = document.querySelector(preview ? '#modal-body' : '#root');
    if (motionAllowed()) surface?.animate([{opacity: .35}, {opacity: 1}], {duration: 240, easing: 'ease-out'});
    return;
  }

  const screen=document.createElement('dialog');
  screen.className='startup-intro';
  screen.classList.toggle('intro-built-in',!visual);
  const duration = profile?.durationMs ?? (isVideo ? 12_000 : visual ? 5000 : builtInDuration);
  screen.style.setProperty('--motion-intro', duration + 'ms');
  screen.dataset.animation = profile?.animation ?? 'default';
  if (profile?.fit) screen.style.setProperty('--intro-fit', profile.fit);
  if (profile?.background) {
    screen.style.setProperty('--intro-background', profile.background);
    screen.style.setProperty('--intro-foreground', foreground(profile.background));
  }
  screen.setAttribute('aria-label',t('startupIntro'));
  const stage = document.createElement('div');
  stage.className = 'intro-visual';
  screen.append(stage);
  if (!visual && profile?.label) {
    const label = document.createElement('span');
    label.className = 'intro-label';
    label.textContent = profile.label;
    stage.append(label);
  }
  let picture:HTMLVideoElement|HTMLImageElement|undefined;
  if(visual) {
    picture=isVideo?document.createElement('video'):document.createElement('img');
    if(picture instanceof HTMLImageElement)picture.alt='';
    picture.src=visual.url;
    picture.className='intro-media';
    stage.append(picture);
  }
  const video=picture instanceof HTMLVideoElement?picture:undefined;
  if(video)video.playsInline=true;
  const close=()=>{if(screen.open)screen.close();};
  screen.addEventListener('click', close);
  screen.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); close(); }
  });
  picture?.addEventListener('error',close,{once:true});
  video?.addEventListener('ended',close,{once:true});

  await new Promise<void>(resolve=>{
    const fullscreen = pref('introFullscreen')==='on' ? window.nuvoraWindow?.introFullscreen : undefined;
    document.body.append(screen);
    showDialog(screen);
    fullscreen?.(true);
    const timeout=setTimeout(close,duration);
    screen.addEventListener('close',()=>{
      clearTimeout(timeout);
      fullscreen?.(false);
      video?.pause();
      screen.remove();
      resolve();
    },{once:true});
    if(video)void video.play().catch(error=>{
      if(!screen.open)return;
      if(error.name!=='NotAllowedError'){close();return;}
      // Some browsers require a user gesture for audible autoplay.
      video.muted=true;
      return video.play().catch(close);
    });
  });
}

export async function presentLaunch() {
  if(alreadyPresented())return;
  presented=true;
  try { sessionStorage.setItem(launchMarker,'1'); } catch { /* This tab cannot store launch state. */ }
  if(pref('intro')==='on')await showIntro();
}
