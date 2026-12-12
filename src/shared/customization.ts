import { validPetAnimation, type PetAnimation } from './pet-animation.js';
import { validThemeVariables, type ThemeVariables } from './theme-variables.js';
import { Problem } from './contracts.js';
import { readComponents, type ComponentMap } from './component-customization.js';

export const paletteTokens = {
  canvas: '--canvas', sidebar: '--surface-soft', surface: '--surface', hover: '--surface-hover',
  text: '--ink', muted: '--muted', border: '--line', accent: '--accent',
  success: '--success', warning: '--warning', error: '--error',
} as const;
export const interfaceOptions = {
  font: ['system', 'serif', 'mono'], density: ['compact', 'normal', 'comfortable'], corners: ['square', 'soft', 'round'],
  textSize: ['small', 'normal', 'large'], conversationWidth: ['focused', 'normal', 'wide'],
} as const;
export const introAnimations = ['default', 'fade', 'zoom', 'slide', 'still'] as const;
export const introFits = ['cover', 'contain'] as const;
export const petMotions = ['idle', 'still'] as const;
export const petSizes = [80, 120, 160, 200] as const;
const imageSlots = ['intro', 'background', 'pet'] as const;

export type CustomPalette = Partial<Record<keyof typeof paletteTokens, string>>;
export type CustomInterface = { [K in keyof typeof interfaceOptions]?: typeof interfaceOptions[K][number] };
export interface CustomIntro {
  animation?: typeof introAnimations[number];
  fit?: typeof introFits[number];
  durationMs?: number;
  background?: string;
  label?: string;
}
export interface CustomPet extends PetAnimation {
  size?: typeof petSizes[number];
  color?: string;
  motion?: typeof petMotions[number];
  name?: string;
}
export interface Customization {
  api: 1;
  components?: ComponentMap;
  variables?: ThemeVariables;
  permission: 'ui.customization';
  light?: CustomPalette;
  dark?: CustomPalette;
  interface?: CustomInterface;
  intro?: CustomIntro;
  pet?: CustomPet;
  images?: Partial<Record<typeof imageSlots[number], string>>;
}

export const customizationColor = /^#[0-9a-f]{6}$/i;
export const petImageLimit = 8 * 1024 * 1024;

export function matchesRaster(type: string, bytes: Uint8Array) {
  const start = (...prefix: number[]) => prefix.every((byte, index) => bytes[index] === byte);
  switch (type) {
    case 'image/png': return start(137, 80, 78, 71, 13, 10, 26, 10);
    case 'image/jpeg': return start(255, 216, 255);
    case 'image/gif': return start(71, 73, 70, 56, 55, 97) || start(71, 73, 70, 56, 57, 97);
    case 'image/webp': return start(82, 73, 70, 70) &&
      [87, 69, 66, 80].every((byte, index) => bytes[index + 8] === byte);
    default: return false;
  }
}

export function embeddedImage(value: unknown) {
  if (typeof value !== 'string' || value.length > 49_152) return;
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || match[2].length % 4) return;
  const [, type, base64] = match;
  const prefix = Uint8Array.from(atob(base64.slice(0, 16)), char => char.charCodeAt(0));
  if (matchesRaster(type, prefix)) return { type, base64 };
}

function invalid(field: string): never { throw new Problem(400, 'plugin_manifest', 'ui.customization / ' + field); }
function fields(value: unknown, allowed: readonly string[], name: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !allowed.includes(key))) invalid(name);
  return value as Record<string, unknown>;
}
const isColor = (value: unknown) => typeof value === 'string' && customizationColor.test(value);
const shortText = (value: unknown) => typeof value === 'string' && value.length <= 48 && !/[\x00-\x1f]/.test(value);
const choice = (value: unknown, choices: readonly unknown[]) => value === undefined || choices.includes(value);

export function readCustomization(value: unknown): Customization {
  const ext = fields(value, ['api', 'permission', 'light', 'dark', 'interface', 'intro', 'pet', 'images', 'components', 'variables'], 'manifest');
  if (ext.api !== 1 || ext.permission !== 'ui.customization') invalid('permission');
  for (const variant of ['light', 'dark']) {
    if (ext[variant] === undefined) continue;
    if (!Object.values(fields(ext[variant], Object.keys(paletteTokens), variant)).every(isColor)) invalid(variant);
  }
  if (ext.variables !== undefined && !validThemeVariables(ext.variables)) invalid('variables');
  if (ext.interface !== undefined) {
    const settings = fields(ext.interface, Object.keys(interfaceOptions), 'interface');
    for (const [key, values] of Object.entries(interfaceOptions)) {
      if (!choice(settings[key], values)) invalid(key);
    }
  }
  if (ext.intro !== undefined) {
    const { animation, fit, durationMs, background, label } = fields(ext.intro, ['animation', 'fit', 'durationMs', 'background', 'label'], 'intro');
    if (!choice(animation, introAnimations) || !choice(fit, introFits) ||
        (durationMs !== undefined && (typeof durationMs !== 'number' || !Number.isInteger(durationMs) || durationMs < 500 || durationMs > 12_000)) ||
        (background !== undefined && !isColor(background)) || (label !== undefined && !shortText(label))) invalid('intro');
  }
  if (ext.pet !== undefined) {
    const { size, color, motion, name, actions, sheet, head, interactions } = fields(ext.pet, ['size', 'color', 'motion', 'name', 'actions', 'sheet', 'head', 'interactions'], 'pet');
    if (!validPetAnimation({sheet, actions, head, interactions}, !!ext.images && Object.hasOwn(ext.images, 'pet'))) invalid('pet.actions');
    if (!choice(size, petSizes) || !choice(motion, petMotions) || (color !== undefined && !isColor(color)) ||
        (name !== undefined && !shortText(name))) invalid('pet');
  }
  if (ext.components !== undefined) readComponents(ext.components);
  if (ext.images !== undefined && !Object.values(fields(ext.images, imageSlots, 'images')).every(embeddedImage)) invalid('images');
  return value as Customization;
}
