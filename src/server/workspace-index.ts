import fs from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { checkedPath, isWorkspacePath } from './files.js';

type Entry = { path: string; directory: boolean };
export type Misses = { unreadable: number; oversized: number; notTextOrChanged: number };
export const misses = (): Misses => ({ unreadable: 0, oversized: 0, notTextOrChanged: 0 });

// A sorted stream, independent of the bounded overview. Recheck authority
// after yielding and check each parent before descending, including on resume.
export async function* workspaceEntries(root: string, check: () => void, skipped: Misses,
  directory = '', recursive = true): AsyncGenerator<Entry> {
  let visited = 0;
  async function* walk(prefix: string): AsyncGenerator<Entry> {
    if (prefix && !isWorkspacePath(prefix)) return;
    let rows: fs.Dirent[];
    try {
      const full = prefix ? checkedPath(root, prefix) : root;
      if (!fs.lstatSync(full).isDirectory() || path.relative(full, fs.realpathSync.native(full))) {
        skipped.unreadable++;
        return;
      }
      rows = fs.readdirSync(full, { withFileTypes: true });
    } catch { skipped.unreadable++; return; }
    rows.sort((a, b) => a.name.localeCompare(b.name, 'en') || (a.name < b.name ? -1 : 1));
    for (const row of rows) {
      if (visited++ % 64 === 0) { await setImmediate(); check(); }
      const name = prefix ? prefix + '/' + row.name : row.name;
      if (row.isSymbolicLink() || !isWorkspacePath(name)) continue;
      if (row.isDirectory() && recursive) yield* walk(name);
      else if (row.isDirectory() || row.isFile()) yield { path: name, directory: row.isDirectory() };
    }
  }
  yield* walk(directory);
}

export function workspaceSize(root: string, file: string) {
  try {
    const full = checkedPath(root, file);
    const stat = fs.lstatSync(full);
    if (stat.isFile() && stat.nlink === 1 && !path.relative(full, fs.realpathSync.native(full))) return stat.size;
  } catch { /* Not a readable regular project file. */ }
}
