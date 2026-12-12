import { themeOverrides } from '../shared/theme-variables.js';
import type { Core, Overview } from '../shared/contracts.js';
import { embeddedImage, interfaceOptions, matchesRaster, paletteTokens } from '../shared/customization.js';
import type { ComponentMap } from '../shared/component-customization.js';
import type { Customization } from '../shared/customization.js';
import type {PluginTheme} from '../shared/plugins.js';
import {t} from './i18n.js';

const read=(key:string, fallback:string)=>localStorage.getItem('nuvora.'+key)??fallback;
const defaults:Record<string,string>={theme:'light',motion:'on',sound:'off',pet:'off',intro:'on',introFullscreen:'off',greeting:'on',petFrequency:'occasionally',petFollow:'off'};
export const pref=(key:string)=>read(key,defaults[key]??'');
export function setPref(key:string,v:string){localStorage.setItem('nuvora.'+key,v);applyTheme();}
const media=matchMedia('(prefers-color-scheme: dark)');
const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)');
export const motionAllowed=()=>pref('motion')==='on'&&!reduceMotion.matches;
let customization: Customization | undefined;
let components: ComponentMap | undefined;
export const appearanceProfile = () => customization;
export const petSourceKey = (core: Core, project: string) => 'petSource.' + core + '.' + project;
export function petPlugins(overview?: Overview) {
  return overview?.plugins.filter(({enabled, manifest: {customization: ui}}) =>
    enabled && (ui?.pet || ui?.images?.pet)).map(row => row.manifest) ?? [];
}

// Only swap the pet fields. Choosing a companion must preserve the active theme and components.
export function withPetSource(profile: Customization | undefined, overview: Overview | undefined, core: Core, project: string) {
  const key = petSourceKey(core, project), id = pref(key);
  if (!id) return profile;
  const source = petPlugins(overview).find(plugin => plugin.id === id)?.customization;
  if (!source && id !== ':builtin') {
    if (overview) localStorage.removeItem('nuvora.' + key);
    return profile;
  }
  return {
    ...(profile ?? {api: 1, permission: 'ui.customization'} as const),
    pet: source?.pet,
    images: {...profile?.images, pet: source?.images?.pet},
  };
}
const overrides = themeOverrides();
export function applyTheme() {
  const root = document.documentElement;
  overrides.reset(root.style);
  const theme = pref('theme');
  const dark = theme === 'dark' || (theme === 'system' && media.matches);
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.motion = pref('motion');
  const colors = dark ? customization?.dark : customization?.light;
  for (const key of Object.keys(paletteTokens) as (keyof typeof paletteTokens)[]) {
    const value = colors?.[key];
    if (value) root.style.setProperty(paletteTokens[key], value);
    else root.style.removeProperty(paletteTokens[key]);
  }
  const accent = customization?.variables?.[dark ? 'dark' : 'light']?.['--accent'] ?? customization?.variables?.common?.['--accent'] ?? colors?.accent;
  for (const [key, value] of Object.entries({
    '--accent-ink': accent && foreground(accent), '--accent-strong': accent,
    '--accent-text': accent, '--focus': accent,
    '--accent-soft': accent && 'color-mix(in srgb, ' + accent + ' 18%, var(--surface))',
    '--ink-soft': colors?.text && 'color-mix(in srgb, ' + colors.text + ' 85%, var(--surface))',
    '--faint': colors?.muted,
    '--line-strong': colors?.border && 'color-mix(in srgb, ' + colors.border + ' 80%, var(--ink))',
  })) {
    if (value) root.style.setProperty(key, value);
    else root.style.removeProperty(key);
  }
  const component = components?.settings?.style;
  for (const [key, value] of Object.entries({
    background: component?.background, foreground: component?.foreground, border: component?.border,
    radius: component?.radius === undefined ? undefined : component.radius + 'px',
  })) {
    if (value) root.style.setProperty('--settings-component-' + key, value);
    else root.style.removeProperty('--settings-component-' + key);
  }
  const settings = customization?.interface;
  for (const key of Object.keys(interfaceOptions) as (keyof typeof interfaceOptions)[]) {
    const attribute = 'data-custom-' + key.replace(/[A-Z]/g, char => '-' + char.toLowerCase());
    const value = settings?.[key];
    if (value) root.setAttribute(attribute, value);
    else root.removeAttribute(attribute);
  }
  overrides.apply(root.style, customization?.variables, dark);
}
media.addEventListener('change',applyTheme);

export function foreground(color:string) {
  const channels=[1,3,5].map(offset => {
    const value=Number.parseInt(color.slice(offset,offset+2),16)/255;
    return value<=0.04045 ? value/12.92 : ((value+0.055)/1.055)**2.4;
  });
  const lightness=channels[0]*0.2126+channels[1]*0.7152+channels[2]*0.0722;
  return lightness>0.179 ? '#000000' : '#ffffff';
}
export function applyPluginTheme(theme?:PluginTheme) {
  const root=document.documentElement;
  root.toggleAttribute('data-plugin-theme',Boolean(theme));
  if (theme) {
    root.style.setProperty('--plugin-accent',theme.accent);
    root.style.setProperty('--plugin-accent-ink',foreground(theme.accent));
    root.style.setProperty('--plugin-banner',theme.banner);
    root.style.setProperty('--plugin-banner-ink',foreground(theme.banner));
  } else {
    for (const token of ['accent','accent-ink','banner','banner-ink']) root.style.removeProperty('--plugin-'+token);
  }
}
const image='image/png,image/jpeg,image/webp,image/gif';
const video=image+',video/mp4,video/webm';
export const mediaSlots={
  background:{accept:video,format:'PNG · JPEG · WebP · GIF · MP4 · WebM',limit:40},
  intro:{accept:video,format:'PNG · JPEG · WebP · GIF · MP4 · WebM',limit:40},
};
export type MediaSlot=keyof typeof mediaSlots;
export type PluginMediaOwner = { core: Core; project: string; id: string };
type LocalMedia={url:string;type:string;name:string;blob:Blob};
type AssetSlot = MediaSlot | 'pet';
type MediaAssets=Partial<Record<AssetSlot,LocalMedia>>;
type MediaFiles=Partial<Record<MediaSlot,Blob>>;
const assets:MediaAssets={}, pluginAssets:MediaAssets={};
const slots = Object.keys(mediaSlots) as MediaSlot[];
export const personalAsset = (slot: MediaSlot) => assets[slot];
export const asset = (slot: AssetSlot) => pluginAssets[slot] ?? assets[slot];
export function isMediaSlot(value:string):value is MediaSlot {return Object.hasOwn(mediaSlots,value);}
let dbPromise:Promise<IDBDatabase>|undefined;
function db() {
  return dbPromise??=new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('nuvora-appearance',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('assets');
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}
function replace(target:MediaAssets,slot:AssetSlot,value?:Blob) {
  const prior=target[slot];
  if (prior?.blob === value) return;
  if(prior)URL.revokeObjectURL(prior.url);
  if(!value){delete target[slot];return;}
  target[slot]={url:URL.createObjectURL(value),type:value.type,name:value instanceof File?value.name:'',blob:value};
}
function mediaKey(slot: AssetSlot | 'introAudio', owner?: PluginMediaOwner) {
  return owner ? JSON.stringify([owner.core, owner.project, owner.id, slot]) : slot;
}
async function readFiles(owner?: PluginMediaOwner): Promise<MediaFiles> {
  const store=(await db()).transaction('assets').objectStore('assets');
  const files=await Promise.all(slots.map(slot=>new Promise<[MediaSlot,Blob|undefined]>((resolve,reject)=>{
    const read=store.get(mediaKey(slot, owner));
    read.onsuccess=()=>resolve([slot, read.result instanceof Blob ? read.result : undefined]);
    read.onerror=()=>reject(read.error);
  })));
  return Object.fromEntries(files);
}
let profileMedia: { key: string; files: Promise<MediaFiles> } | undefined;
export function readPluginMedia(owner: PluginMediaOwner) {
  const key = mediaKey('intro', owner);
  if (profileMedia?.key === key) return profileMedia.files;
  const files = readFiles(owner).catch((): MediaFiles => ({}));
  profileMedia = {key, files};
  return files;
}
export async function restoreAppearance() {
  const files = await readFiles();
  for (const slot of slots) replace(assets, slot, files[slot]);
}
const profileSlots: AssetSlot[] = [...slots, 'pet'];
const embeddedBlobs: Partial<Record<AssetSlot, {source: string; blob: Blob}>> = {};
export function applyAppearanceProfile(theme?: PluginTheme, profile?: Customization, files?: MediaFiles, uiComponents = profile?.components) {
  customization = profile;
  components = uiComponents;
  applyPluginTheme(theme);
  applyTheme();
  for (const slot of profileSlots) {
    const source = profile?.images?.[slot];
    if (source !== embeddedBlobs[slot]?.source) {
      delete embeddedBlobs[slot];
      const image = embeddedImage(source);
      if (image && source) {
        const bytes = Uint8Array.from(atob(image.base64), char => char.charCodeAt(0));
        embeddedBlobs[slot] = {source, blob: new Blob([bytes], {type: image.type})};
      }
    }
    const local = slot === 'pet' ? undefined : files?.[slot];
    replace(pluginAssets, slot, local ?? embeddedBlobs[slot]?.blob);
  }
}
export async function saveAsset(slot:MediaSlot,value?:File,owner?:PluginMediaOwner) {
  const rule=mediaSlots[slot];
  if (value && (!rule.accept.split(',').includes(value.type) || !value.size || value.size > rule.limit * 1024 * 1024 ||
      (value.type.startsWith('image/') && !matchesRaster(value.type, new Uint8Array(await value.slice(0,12).arrayBuffer()))))) {
    throw Error(t('assetInvalid')+' · '+rule.format+' / '+rule.limit+' MiB');
  }
  const store=await db();
  await new Promise<void>((resolve,reject)=>{
    const tx=store.transaction('assets','readwrite');
    if(value)tx.objectStore('assets').put(value,mediaKey(slot,owner));
    else tx.objectStore('assets').delete(mediaKey(slot,owner));
    tx.oncomplete=()=>resolve();
    tx.onabort=()=>reject(tx.error);
  });
  if (owner) profileMedia = undefined;
  else replace(assets,slot,value);
}
export async function removePluginMedia(owner: PluginMediaOwner) {
  const database = await db();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction('assets', 'readwrite');
    const records = transaction.objectStore('assets');
    for (const slot of profileSlots) records.delete(mediaKey(slot, owner));
    records.delete(mediaKey('introAudio', owner));
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
  profileMedia = undefined;
}
export const hasBg=()=>Boolean(personalAsset('background'));
export async function saveBg(value?:File){await saveAsset('background',value);paintBg();}
export function paintBg(){const hero=document.querySelector('.project-banner, .daily-appearance');if(!hero)return;
  const background=asset('background');
  const prior=hero.querySelector<HTMLImageElement|HTMLVideoElement>('.user-bg');
  if (prior && prior.src === background?.url) {
    if (prior instanceof HTMLVideoElement) prior.muted=pref('sound')!=='on';
    return;
  }
  prior?.remove();
  if(!background)return;
  const el=background.type.startsWith('video')?document.createElement('video'):document.createElement('img');
  el.className='user-bg';el.setAttribute('aria-hidden','true');el.src=background.url;
  if(el instanceof HTMLVideoElement){el.loop=true;el.autoplay=true;el.playsInline=true;el.muted=pref('sound')!=='on';el.play().catch(()=>{});}
  hero.prepend(el);
}

