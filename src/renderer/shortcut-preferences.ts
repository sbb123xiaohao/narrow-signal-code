import { viewPreferences } from '../web/view-preferences.js';
import { createSignal } from 'solid-js';
import { changeShortcuts, effectiveShortcut, readShortcutOverrides } from '../shared/shortcuts.js';
import type { DesktopShortcutProfile, ShortcutChange, ShortcutChangeResult, ShortcutId, ShortcutPlatform } from '../shared/shortcuts.js';
import { api } from '../web/ui.js';

const storageKey = 'nuvora.shortcuts.v1';
const browserPlatform = /^Mac/i.test(navigator.platform) ? 'mac' : 'other';

function browserOverrides() {
  try {
    return readShortcutOverrides(JSON.parse(viewPreferences.getItem(storageKey) ?? '{}'), browserPlatform);
  } catch {
    return {};
  }
}

const [platform, setPlatform] = createSignal<ShortcutPlatform>(browserPlatform);
const [overrides, setOverrides] = createSignal(browserOverrides());
const [ready, setReady] = createSignal(false);
let desktop = false;

function initialize(profile?: DesktopShortcutProfile) {
  if (ready()) return;
  desktop = Boolean(profile);
  if (profile) {
    setPlatform(profile.platform);
    setOverrides(profile.overrides);
  }
  setReady(true);
}

function storageChanged(event: StorageEvent) {
  if (!desktop && (event.key === storageKey || event.key === null)) setOverrides(browserOverrides());
}

async function change(value: ShortcutChange): Promise<ShortcutChangeResult> {
  const result = desktop
    ? await api<ShortcutChangeResult>('desktop/shortcuts', value)
    : changeShortcuts(browserOverrides(), value, platform());
  if (result.ok) {
    if (!desktop) viewPreferences.setItem(storageKey, JSON.stringify(result.overrides));
    setOverrides(result.overrides);
  }
  return result;
}

function binding(id: ShortcutId) {
  return effectiveShortcut(id, platform(), overrides());
}

export const shortcutPreferences = { binding, platform, ready, initialize, storageChanged, change };
