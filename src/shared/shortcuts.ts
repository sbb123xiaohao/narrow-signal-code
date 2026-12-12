export type ShortcutPlatform = 'mac' | 'other';

type ShortcutAction = {
  label: string;
  scope: 'workspace' | 'workspaceOrComposer' | 'composer' | 'dismiss';
  defaultKey: string | null;
};

export const shortcutActions = {
  openPalette: { label: 'shortcutOpenPalette', scope: 'workspaceOrComposer', defaultKey: 'K' },
  sendMessage: { label: 'shortcutSendMessage', scope: 'composer', defaultKey: 'Enter' },
  closeDialog: { label: 'shortcutCloseDialog', scope: 'dismiss', defaultKey: 'Escape' },
  openPreferences: { label: 'shortcutOpenPreferences', scope: 'workspace', defaultKey: null },
  searchHistory: { label: 'historySearch', scope: 'workspace', defaultKey: null },
  newSession: { label: 'newSession', scope: 'workspace', defaultKey: null },
  focusComposer: { label: 'shortcutFocusComposer', scope: 'workspace', defaultKey: null },
  switchCore: { label: 'shortcutSwitchCore', scope: 'workspace', defaultKey: null },
} as const satisfies Record<string, ShortcutAction>;

export type ShortcutId = keyof typeof shortcutActions;
export const shortcutIds = Object.keys(shortcutActions) as ShortcutId[];

export function defaultShortcut(id: ShortcutId, platform: ShortcutPlatform) {
  const key = shortcutActions[id].defaultKey;
  if (key === 'Escape' || key === null) return key;
  return (platform === 'mac' ? 'Meta+' : 'Control+') + key;
}

export const shortcutModifiers = ['Control', 'Alt', 'Shift', 'Meta'] as const;
const namedKeys = /^(?:Enter|Escape|Tab|Space|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)|F(?:[1-9]|1[0-9]|2[0-4]))$/;

export function shortcutKey(value: string) {
  if (value === ' ') return 'Space';
  if (value === '+') return 'Plus';
  if (/^[a-z0-9,./;'\[\]\\=\x60-]$/i.test(value)) return value.toUpperCase();
  return namedKeys.test(value) || value === 'Plus' ? value : null;
}

export type EditableShortcutId = Exclude<ShortcutId, 'closeDialog'>;
export type ShortcutOverrides = Partial<Record<EditableShortcutId, string | null>>;

export type ShortcutChange =
  | { type: 'assign'; id: EditableShortcutId; binding: string | null }
  | { type: 'reset'; id: EditableShortcutId }
  | { type: 'resetAll' };

export type ShortcutChangeResult =
  | { ok: true; overrides: ShortcutOverrides }
  | { ok: false; reason: 'invalid' | 'reserved' }
  | { ok: false; reason: 'conflict'; id: EditableShortcutId; other: ShortcutId };

export interface DesktopShortcutProfile {
  platform: ShortcutPlatform;
  overrides: ShortcutOverrides;
}

export function effectiveShortcut(id: ShortcutId, platform: ShortcutPlatform, overrides: ShortcutOverrides) {
  const override = id === 'closeDialog' ? undefined : overrides[id];
  return override === undefined ? defaultShortcut(id, platform) : override;
}

export function isEditableShortcut(id: unknown): id is EditableShortcutId {
  return typeof id === 'string' && id !== 'closeDialog' && Object.hasOwn(shortcutActions, id);
}

const reservedKeys = /^(?:Escape|Tab|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow.+|F[13567]|F1[012])$/;
const browserBindings = new Set(['B', 'D', 'F', 'H', 'J', 'L', 'N', 'O', 'P', 'R', 'S', 'T', 'U', 'W']);

function bindingProblem(id: EditableShortcutId, binding: unknown): 'invalid' | 'reserved' | undefined {
  if (binding === null) return;
  if (typeof binding !== 'string' || binding.length > 60) return 'invalid';
  const modifiers = binding.split('+');
  const key = modifiers.pop() ?? '';
  if (shortcutKey(key) !== key || modifiers.join('+') !== shortcutModifiers.filter(mod => modifiers.includes(mod)).join('+'))
    return 'invalid';
  const primary = modifiers.includes('Control') || modifiers.includes('Meta');
  const alt = modifiers.includes('Alt');
  const onlyShift = modifiers.length === 1 && modifiers[0] === 'Shift';
  if (!primary && !alt && !(onlyShift && id === 'sendMessage' && key === 'Enter') && !/^F\d+$/.test(key))
    return 'invalid';
  if (
    reservedKeys.test(key) ||
    (primary && !alt && /^[ACVXYZ]$/.test(key)) ||
    (primary && !alt && browserBindings.has(key)) ||
    (modifiers.includes('Meta') && /^[MQ]$/.test(key)) ||
    (alt && !primary && ['F4', 'Space'].includes(key))
  ) return 'reserved';
}

function conflictingShortcut(id: ShortcutId, platform: ShortcutPlatform, overrides: ShortcutOverrides) {
  const binding = effectiveShortcut(id, platform, overrides);
  return binding ? shortcutIds.find(other => other !== id && effectiveShortcut(other, platform, overrides) === binding) : undefined;
}

export function readShortcutOverrides(value: unknown, platform: ShortcutPlatform): ShortcutOverrides {
  const overrides: ShortcutOverrides = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return overrides;
  for (const id of shortcutIds) {
    if (!isEditableShortcut(id) || !Object.hasOwn(value, id)) continue;
    const binding = (value as Record<string, unknown>)[id];
    if ((binding === null || typeof binding === 'string') && !bindingProblem(id, binding))
      overrides[id] = binding;
  }
  return shortcutIds.some(id => conflictingShortcut(id, platform, overrides)) ? {} : overrides;
}

export function changeShortcuts(
  overrides: ShortcutOverrides, change: unknown, platform: ShortcutPlatform,
): ShortcutChangeResult {
  if (!change || typeof change !== 'object' || Array.isArray(change)) return { ok: false, reason: 'invalid' };
  const { type, id, binding } = change as Record<string, unknown>;
  if (type === 'resetAll') return { ok: true, overrides: {} };
  if (!isEditableShortcut(id)) return { ok: false, reason: 'invalid' };

  const next = { ...overrides };
  if (type === 'assign' && (binding === null || typeof binding === 'string')) {
    const reason = bindingProblem(id, binding);
    if (reason) return { ok: false, reason };
    next[id] = binding;
  } else if (type === 'reset') {
    delete next[id];
  } else return { ok: false, reason: 'invalid' };

  const conflict = conflictingShortcut(id, platform, next);
  return conflict ? { ok: false, reason: 'conflict', id, other: conflict } : { ok: true, overrides: next };
}
