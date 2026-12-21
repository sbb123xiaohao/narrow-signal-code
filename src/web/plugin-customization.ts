import { interfaceOptions, introAnimations, introFits, paletteTokens, petMotions, petSizes, readCustomization } from '../shared/customization.js';
import { componentNames, reasoningControls, type ComponentMap } from '../shared/component-customization.js';
import type { CustomPalette } from '../shared/customization.js';
import type { InstalledPlugin, PluginManifest } from '../shared/plugins.js';
import { mediaSlots, readPluginMedia, saveAsset } from './appearance.js';
import type { MediaSlot, PluginMediaOwner } from './appearance.js';
import { err, t } from './i18n.js';
import { pickFile } from './modals.js';
import { manifestSource } from './plugins.js';
import { getOver, getProject } from './state.js';
import { api, btn, core, dialog, E, modal, opts, titlebar } from './ui.js';

const paletteLabels: Record<keyof typeof paletteTokens, string> = {
  canvas: 'customCanvas', sidebar: 'customSidebar', surface: 'customSurface', hover: 'customHover',
  text: 'customText', muted: 'customMuted', border: 'customBorder', accent: 'customAccent',
  success: 'customSuccess', warning: 'customWarning', error: 'error',
};
const mediaLabels: Record<MediaSlot, string> = { background: 'background', intro: 'introVisual' };
const sizes = petSizes.map(size => String(size));
const owner = (id: string): PluginMediaOwner => ({core, project: getProject().id, id});
let editing: { form: HTMLFormElement; target: PluginMediaOwner; row?: InstalledPlugin } | undefined;

function text(name: string, label: string, value = '', max = 48, required = false) {
  return `<label class="field"><span>${E(t(label))}</span><input name="${name}" value="${E(value)}" maxlength="${max}" ${required ? 'required' : ''}></label>`;
}
function select(name: string, label: string, values: readonly string[], value = '', units = '') {
  const options = values.map(option => [option, units ? option + units : t('customOption.' + option)]);
  return `<label class="field"><span>${E(t(label))}</span><select name="${name}">${opts([['', t('customDefault')], ...options], value)}</select></label>`;
}
function color(name: string, label: string, value?: string, fallback = '#6f6f70') {
  return `<div class="customization-color"><label><input type="checkbox" name="use.${name}" ${value ? 'checked' : ''}>${E(t(label))}</label>
    <input type="color" name="${name}" value="${E(value ?? fallback)}" aria-label="${E(t(label))}"></div>`;
}
function palette(variant: 'light' | 'dark', colors?: CustomPalette) {
  const theme = getComputedStyle(document.documentElement);
  const aliases: Partial<Record<keyof CustomPalette, string>> = { hover: 'surface-hover', text: 'ink', border: 'line' };
  return `<details class="customization-section"><summary>${E(t(variant))}</summary><div class="customization-grid">
    ${(Object.keys(paletteLabels) as (keyof CustomPalette)[]).map(key => {
      const token = aliases[key] ?? key;
      return color(`${variant}.${key}`, paletteLabels[key], colors?.[key], theme.getPropertyValue(`--${variant}-${token}`).trim());
    }).join('')}
    </div></details>`;
}

function componentsForm(components?: ComponentMap) {
  return `<details class="customization-section"><summary>${E(t('customComponents'))}</summary>
    ${componentNames.map(name => {
      const item = components?.[name];
      const style = item?.style;
      const prefix = 'component.' + name + '.';
      return `<details class="customization-section"><summary>${E(t('component.' + name))}</summary><div class="customization-grid">
        ${color(prefix + 'background', 'customCanvas', style?.background)}
        ${color(prefix + 'foreground', 'customText', style?.foreground)}
        ${color(prefix + 'border', 'customBorder', style?.border)}
        <label class="field"><span>${E(t('customCorners'))} (px)</span><input type="number" min="0" max="32" name="${prefix}radius" value="${style?.radius ?? ''}"></label>
        ${name === 'reasoning' ? select(prefix + 'control', 'reasoningControlStyle', reasoningControls, item?.reasoning?.control)
          + text(prefix + 'label', 'reasoningControlLabel', item?.reasoning?.label, 32) : ''}
        ${name === 'generation' ? `<label class="field"><span>${E(t('replyPhrasesLabel'))}</span>
          <textarea rows="4" name="${prefix}phrases" placeholder="${E(t('thinkingNow'))}">${E(item?.phrases?.join('\n'))}</textarea></label>` : ''}
        </div></details>`;
    }).join('')}
    </details>`;
}

export async function editCustomization(row?: InstalledPlugin) {
  const target = owner(row?.manifest.id ?? 'appearance-' + crypto.randomUUID().slice(0, 12));
  const ext = row?.manifest.customization;
  const canApply = !row || row.enabled || !(row.manifest.tools.length || row.manifest.skills?.length || row.manifest.titlebar || row.manifest.runtime || row.manifest.pages);
  const profileTitle = row?.manifest.name ?? t('customNew');
  dialog(titlebar(profileTitle) + `<div class="plugin-manager">
    <div class="actions">${btn('plugin-list', t('back'), '', 'textbtn')}</div>
    <form id="plugin-customization-form" autocomplete="off">
      ${text('name', 'name', row?.manifest.name, 100, true)}
      ${palette('light', ext?.light)}${palette('dark', ext?.dark)}
      ${componentsForm(ext?.components)}
      <details class="customization-section"><summary>CSS · JSON</summary>
        <label class="field"><span>customization.variables</span><textarea name="variables" rows="8" spellcheck="false" placeholder='{"common":{"--radius-md":"8px"},"light":{},"dark":{}}'>${E(ext?.variables ? JSON.stringify(ext.variables, null, 2) : '')}</textarea></label>
      </details>
      <details class="customization-section"><summary>${E(t('general'))}</summary><div class="customization-grid">
        ${select('font', 'customFont', interfaceOptions.font, ext?.interface?.font)}
        ${select('density', 'customDensity', interfaceOptions.density, ext?.interface?.density)}
        ${select('corners', 'customCorners', interfaceOptions.corners, ext?.interface?.corners)}
        ${select('textSize', 'customTextSize', interfaceOptions.textSize, ext?.interface?.textSize)}
        ${select('conversationWidth', 'customConversationWidth', interfaceOptions.conversationWidth, ext?.interface?.conversationWidth)}
      </div></details>
      <details class="customization-section" open><summary>${E(t('customIntro'))}</summary><div class="customization-grid">
        ${select('animation', 'customAnimation', introAnimations, ext?.intro?.animation)}
        ${select('fit', 'customFit', introFits, ext?.intro?.fit)}
        <label class="field"><span>${E(t('customDuration'))}</span><input type="number" name="durationMs" min="500" max="12000" step="1" value="${ext?.intro?.durationMs ?? ''}"></label>
        ${text('label', 'customIntroLabel', ext?.intro?.label)}
        ${color('intro.background', 'customCanvas', ext?.intro?.background)}
      </div></details>
      <details class="customization-section"><summary>${E(t('workspacePet'))}</summary><div class="customization-grid">
        ${text('petName', 'name', ext?.pet?.name)}${select('size', 'customPetSize', sizes, ext?.pet?.size?.toString(), ' px')}
        ${select('petMotion', 'customAnimation', petMotions, ext?.pet?.motion)}${color('pet.color', 'customPetColor', ext?.pet?.color, '#779078')}
      </div></details>
      <div class="dialogactions">${canApply ? `<button class="btn" type="submit">${E(t('save'))}</button>
        <button class="btn primary" type="submit" value="apply">${E(t('customSaveApply'))}</button>` : `<button class="btn primary">${E(t('save'))}</button>`}</div>
    </form>
    ${ext ? `<section id="plugin-customization-media" class="customization-section" aria-label="${E(t('customMedia'))}"></section>` : ''}
  </div>`, true);
  const form = modal.querySelector<HTMLFormElement>('#plugin-customization-form')!;
  editing = {form, target, row};
  if (row && ext) await paintMedia(form, target, row);
}

async function paintMedia(form: HTMLFormElement, target: PluginMediaOwner, row: InstalledPlugin) {
  const files = await readPluginMedia(target);
  if (!form.isConnected) return;
  const section = modal.querySelector('#plugin-customization-media')!;
  section.innerHTML = `<h3>${E(t('customMedia'))}</h3><p class="hint">${E(t('customMediaHelp'))}</p>
    ${(Object.keys(mediaLabels) as MediaSlot[]).map(slot => {
      const file = files[slot];
      const bundled = row.manifest.customization?.images?.[slot];
      return `<div class="preference-row"><div><strong>${E(t(mediaLabels[slot]))}</strong>
        <small>${E(file instanceof File ? file.name : bundled ? t('customBundledImage') : mediaSlots[slot].format)}</small></div>
        <div class="actions">${btn('plugin-customization-upload', t('choose'), 'files', 'btn', slot)}
        ${file ? btn('plugin-customization-remove-media', t('remove'), 'close', 'btn', slot) : ''}</div></div>`;
    }).join('')}`;
}

export async function updateCustomizationMedia(slot: MediaSlot, upload: boolean) {
  const entry = editing;
  if (!entry?.row || !entry.form.isConnected || !entry.row.manifest.customization || !Object.hasOwn(mediaSlots, slot)) return;
  const file = upload ? (await pickFile(mediaSlots[slot].accept))[0] : undefined;
  if ((upload && !file) || !entry.form.isConnected) return;
  const active = getOver().plugins.find(plugin => plugin.manifest.id === entry.target.id);
  if (core !== entry.target.core || getProject().id !== entry.target.project || active?.revision !== entry.row.revision)
    throw Error(err('plugin_changed'));
  await saveAsset(slot, file, entry.target);
  await paintMedia(entry.form, entry.target, entry.row);
  return true;
}

export async function saveCustomization(form: HTMLFormElement, data: FormData, apply: boolean) {
  const entry = editing;
  if (entry?.form !== form || entry.target.core !== core || entry.target.project !== getProject().id) return;
  const current = entry.row?.manifest;
  const field = (name: string) => String(data.get(name) ?? '').trim() || undefined;
  const selectedColor = (name: string) => data.has('use.' + name) ? field(name) : undefined;
  const colors = (variant: string) => Object.fromEntries(Object.keys(paletteTokens)
    .map(key => [key, selectedColor(variant + '.' + key)]).filter(([, value]) => value !== undefined));
  const components: ComponentMap = {};
  for (const name of componentNames) {
    const prefix = 'component.' + name + '.';
    const radius = field(prefix + 'radius');
    const style = {
      background: selectedColor(prefix + 'background'), foreground: selectedColor(prefix + 'foreground'),
      border: selectedColor(prefix + 'border'), radius: radius === undefined ? undefined : Number(radius),
    };
    const hasStyle = Object.values(style).some(value => value !== undefined);
    const widget = current?.customization?.components?.[name]?.widget;
    const control = reasoningControls.find(value => value === field(prefix + 'control'));
    const label = field(prefix + 'label');
    const reasoning = name === 'reasoning' && (control || label) ? {control, label} : undefined;
    const phrases = name === 'generation' ? field(prefix + 'phrases')?.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : undefined;
    if (hasStyle || widget || reasoning || phrases?.length) components[name] = {
      ...(phrases?.length ? {phrases} : {}),
      ...(hasStyle ? {style} : {}), ...(widget ? {widget} : {}), ...(reasoning ? {reasoning} : {}),
    };
  }
  const variables = field('variables');
  const customization = readCustomization(JSON.parse(JSON.stringify({
    api: 1, permission: 'ui.customization', components: Object.keys(components).length ? components : undefined, images: current?.customization?.images,
    variables: variables ? JSON.parse(variables) : undefined,
    light: colors('light'), dark: colors('dark'),
    interface: Object.fromEntries(Object.keys(interfaceOptions).map(key => [key, field(key)])),
    intro: { animation: field('animation'), fit: field('fit'), durationMs: field('durationMs') ? Number(field('durationMs')) : undefined,
      background: selectedColor('intro.background'), label: field('label') },
    pet: { ...current?.customization?.pet, size: field('size') ? Number(field('size')) : undefined, color: selectedColor('pet.color'),
      motion: field('petMotion'), name: field('petName') },
  })));
  const manifest: PluginManifest = {
    ...(current ?? {format:'nuvora-plugin-v1', id:entry.target.id, version:'1.0.0', description:'', modes:['chat','plan','build'], tools:[]}),
    name: field('name') ?? '', customization,
  };
  const buttons = form.querySelectorAll('button');
  buttons.forEach(button => button.disabled = true);
  try {
    await api('plugin', {action:'save', id:current?.id, revision:entry.row?.revision, source:manifestSource(manifest), applyCustomization:apply});
    return entry.target.id;
  } finally { buttons.forEach(button => button.disabled = false); }
}
