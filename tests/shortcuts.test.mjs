import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { desktopShortcutPreferences } from '../dist/desktop/shortcut-preferences.js';
import { changeShortcuts, defaultShortcut, effectiveShortcut, readShortcutOverrides } from '../dist/shared/shortcuts.js';

test('platform defaults and explicit removal resolve through one shortcut table', () => {
  assert.equal(defaultShortcut('openPalette', 'other'), 'Control+K');
  assert.equal(defaultShortcut('sendMessage', 'mac'), 'Meta+Enter');
  assert.equal(defaultShortcut('closeDialog', 'mac'), 'Escape');
  assert.equal(defaultShortcut('newSession', 'other'), null);
  assert.equal(effectiveShortcut('sendMessage', 'other', { sendMessage: null }), null);
});

test('conflicts include both actions and a failed reset preserves current bindings', () => {
  assert.deepEqual(changeShortcuts({}, { type: 'assign', id: 'sendMessage', binding: 'Control+K' }, 'other'),
    { ok: false, reason: 'conflict', id: 'sendMessage', other: 'openPalette' });
  const overrides = { openPalette: null, newSession: 'Control+K' };
  assert.deepEqual(changeShortcuts(overrides, { type: 'reset', id: 'openPalette' }, 'other'),
    { ok: false, reason: 'conflict', id: 'openPalette', other: 'newSession' });
  assert.deepEqual(overrides, { openPalette: null, newSession: 'Control+K' });
  assert.deepEqual(changeShortcuts({}, { type: 'assign', id: 'sendMessage', binding: 'Control+V' }, 'other'),
    { ok: false, reason: 'reserved' });
  assert.deepEqual(changeShortcuts({}, { type: 'assign', id: 'closeDialog', binding: null }, 'other'),
    { ok: false, reason: 'invalid' });
  assert.deepEqual(changeShortcuts({}, { type: 'assign', id: 'sendMessage', binding: 'Shift+Enter' }, 'other'),
    { ok: true, overrides: { sendMessage: 'Shift+Enter' } });
});

test('desktop shortcut profiles persist and corrupted records fall back to defaults', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuvora-shortcuts-profile-'));
  try {
    const profile = desktopShortcutPreferences(dir);
    const alternate = profile.read().platform === 'mac' ? 'Shift+Meta+Enter' : 'Control+Shift+Enter';
    assert.equal(profile.change({ type: 'assign', id: 'sendMessage', binding: alternate }).ok, true);
    assert.deepEqual(desktopShortcutPreferences(dir).read().overrides, { sendMessage: alternate });
    assert.equal(profile.change({ type: 'assign', id: 'sendMessage', binding: null }).ok, true);
    assert.deepEqual(desktopShortcutPreferences(dir).read().overrides, { sendMessage: null });
    assert.equal(profile.change({ type: 'resetAll' }).ok, true);
    assert.deepEqual(desktopShortcutPreferences(dir).read().overrides, {});
    fs.writeFileSync(path.join(dir, 'shortcuts-v1.json'), '{"broken"');
    assert.deepEqual(desktopShortcutPreferences(dir).read().overrides, {});
    assert.deepEqual(readShortcutOverrides({ openPreferences: 'Control+K', openPalette: 'Control+K' }, 'other'), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
