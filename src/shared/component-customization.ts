import { Problem } from './contracts.js';

export const componentNames = [
  'brand', 'titlebar', 'sidebar', 'sessions', 'conversation-header', 'messages',
  'empty-conversation', 'composer', 'reasoning', 'generation', 'todos', 'inspector', 'settings',
] as const;

export type ComponentName = typeof componentNames[number];

export interface ComponentStyle {
  background?: string;
  foreground?: string;
  border?: string;
  radius?: number;
}

export const reasoningControls = ['select', 'menu', 'cycle'] as const;

export interface ReasoningControl {
  control?: typeof reasoningControls[number];
  label?: string;
}

export interface ComponentCustomization {
  style?: ComponentStyle;
  reasoning?: ReasoningControl;
  phrases?: string[];
  widget?: { html: string; css?: string; height?: number };
}
export type ComponentMap = Partial<Record<ComponentName, ComponentCustomization>>;

function invalid(): never {
  throw new Problem(400, 'plugin_manifest', 'ui.customization / components');
}

function fields(value: unknown, allowed: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !allowed.includes(key))) invalid();
  return value as Record<string, unknown>;
}

export function supportsWidget(name: ComponentName) {
  return name !== 'settings' && name !== 'reasoning' && name !== 'generation';
}

export function readComponents(value: unknown): ComponentMap {
  for (const [name, raw] of Object.entries(fields(value, componentNames))) {
    const config = fields(raw, name === 'reasoning' ? ['style', 'reasoning'] :
      name === 'generation' ? ['style', 'phrases'] : ['style', 'widget']);
    if (config.phrases !== undefined) {
      const phrases = config.phrases;
      if (!Array.isArray(phrases) || phrases.length < 1 || phrases.length > 16 ||
          phrases.some(phrase => typeof phrase !== 'string' || !phrase.trim() || phrase.length > 48 ||
            /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(phrase))) invalid();
    }
    if (config.reasoning !== undefined) {
      const {control, label} = fields(config.reasoning, ['control', 'label']);
      if ((control !== undefined && !reasoningControls.some(option => option === control)) ||
          (label !== undefined && (typeof label !== 'string' || !label.trim() || label.length > 32 || /[\x00-\x1f]/.test(label)))) invalid();
    }
    if (config.style !== undefined) {
      const {background, foreground, border, radius} = fields(config.style, ['background', 'foreground', 'border', 'radius']);
      if ([background, foreground, border].some(color => color !== undefined &&
          (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color))) ||
          (radius !== undefined && (typeof radius !== 'number' || !Number.isInteger(radius) || radius < 0 || radius > 32))) invalid();
    }
    if (config.widget !== undefined) {
      const {html, css, height} = fields(config.widget, ['html', 'css', 'height']);
      if (!supportsWidget(name as ComponentName) || typeof html !== 'string' || !html.trim() || html.length > 8000 ||
          (css !== undefined && (typeof css !== 'string' || css.length > 4000)) ||
          (height !== undefined && (typeof height !== 'number' || !Number.isInteger(height) || height < 24 ||
            height > (name === 'brand' || name === 'titlebar' ? 40 : 220)))) invalid();
    }
  }
  return value as ComponentMap;
}
