import fs from 'node:fs';
import path from 'node:path';
import { Problem } from '../shared/contracts.js';
import type { Core } from '../shared/contracts.js';
import { pluginFitsCore, pluginManifestLimit, pluginUsesNode } from '../shared/plugins.js';
import type { PluginFolderListing } from '../shared/plugins.js';
import { manifest } from './plugins.js';

export function pluginFolders(home: string, root: string | undefined, core: Core): PluginFolderListing {
  const directories: PluginFolderListing['directories'] = [{ id: 'user', path: path.join(home, 'plugins') }];
  if (root && core === 'work') directories.push({ id: 'project', path: path.join(root, '.nuvora', 'plugins') });
  const result: PluginFolderListing = { directories, entries: [], issues: [] };
  let remaining = 2 * 1024 * 1024;
  for (const directory of directories) {
    let entries: fs.Dirent[];
    try {
      if (!fs.existsSync(directory.path)) continue;
      if (fs.realpathSync(directory.path) !== directory.path) throw Error();
      entries = fs.readdirSync(directory.path, { withFileTypes: true })
        .filter(entry => entry.isFile() && !entry.isSymbolicLink() && !entry.name.startsWith('.') && entry.name.endsWith('.json'))
        .sort((a,b) => a.name.localeCompare(b.name, 'en'));
    } catch {
      result.issues.push({ directory: directory.id, file: '', code: 'plugin_folder_unreadable' });
      continue;
    }
    if (entries.length > 64) result.issues.push({ directory: directory.id, file: '', code: 'plugin_folder_limit' });
    for (const entry of entries.slice(0, 64)) {
      if (remaining < pluginManifestLimit) {
        result.issues.push({ directory: directory.id, file: '', code: 'plugin_folder_limit' });
        break;
      }
      let fd: number | undefined;
      try {
        const full = path.join(directory.path, entry.name);
        if (fs.realpathSync(full) !== full) throw Error();
        const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
        fd = fs.openSync(full, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.size > pluginManifestLimit) throw new Problem(400, 'plugin_manifest');
        const bytes = Buffer.alloc(pluginManifestLimit + 1);
        let count = 0;
        while (count < bytes.length) {
          const read = fs.readSync(fd, bytes, count, bytes.length - count, null);
          if (!read) break;
          count += read;
        }
        remaining -= count;
        if (count > pluginManifestLimit) throw new Problem(400, 'plugin_manifest');
        const plugin = manifest(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, count)));
        result.entries.push({
          directory: directory.id, file: entry.name, manifest: plugin,
          compatible: pluginFitsCore(plugin.modes, plugin.tools.some(tool => tool.files === 'selected'), core, pluginUsesNode(plugin.tools)),
        });
      } catch (error) {
        result.issues.push({ directory: directory.id, file: entry.name,
          code: error instanceof Problem ? error.code : 'plugin_folder_unreadable' });
      } finally { if (fd !== undefined) fs.closeSync(fd); }
    }
  }
  return result;
}
