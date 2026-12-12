import { shortcutActions } from '../shared/shortcuts.js';
import type { ShortcutId, ShortcutPlatform } from '../shared/shortcuts.js';
import { t } from '../web/i18n.js';

const macModifiers: Record<string, string> = { Control: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' };

export function formatShortcut(binding: string | null, platform: ShortcutPlatform) {
  if (!binding) return '';
  const parts = binding.split('+');
  const key = parts.pop();
  const label = key === 'Escape' ? 'Esc' : key === 'Plus' ? '+' : key;
  if (platform === 'mac') return parts.map(part => macModifiers[part] ?? part).join('') + label;
  return [...parts.map(part => part === 'Control' ? 'Ctrl' : part), label].join('+');
}

export function shortcutName(id: ShortcutId) {
  return t(shortcutActions[id].label);
}

export function normalizeShortcutSearch(value: string) {
  return value.toLowerCase()
    .replace(/⌘|\b(?:cmd|command)\b/g, 'meta+')
    .replace(/⌃|\bctrl\b/g, 'control+')
    .replace(/⌥|\boption\b/g, 'alt+')
    .replace(/⇧/g, 'shift+')
    .replace(/↵|\breturn\b/g, 'enter')
    .replace(/\bescape\b/g, 'esc')
    .replace(/\+\s*\+$/, '+plus')
    .replace(/[\s+]/g, '');
}
