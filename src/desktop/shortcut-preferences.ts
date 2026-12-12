import fs from 'node:fs';
import path from 'node:path';
import { durableJson } from '../server/durable.js';
import { changeShortcuts, readShortcutOverrides } from '../shared/shortcuts.js';
import type { DesktopShortcutProfile } from '../shared/shortcuts.js';

export function desktopShortcutPreferences(directory: string) {
  const filename = path.join(directory, 'shortcuts-v1.json');
  const platform = process.platform === 'darwin' ? 'mac' : 'other';

  function read(): DesktopShortcutProfile {
    try {
      return { platform, overrides: readShortcutOverrides(JSON.parse(fs.readFileSync(filename, 'utf8')), platform) };
    } catch {
      return { platform, overrides: {} };
    }
  }

  function change(value: unknown) {
    const result = changeShortcuts(read().overrides, value, platform);
    if (result.ok) durableJson(filename, result.overrides);
    return result;
  }

  return { read, change };
}
