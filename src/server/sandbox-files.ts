import fs from 'node:fs';
import path from 'node:path';
import { Problem } from '../shared/contracts.js';
import { checkedPath, INSPECTION_LIMIT, isWorkspacePath, scan, workspaceRoot } from './files.js';

export const projectBytesLimit = 32 * 1024 * 1024;
export const maxSnapshotEntries = 5000;
export type ProjectFile = { text: string; mode: number | null };
export type SandboxSnapshot = { files: Map<string, string>; modes: Map<string, number>; omitted: boolean };

function sameFile(left: fs.BigIntStats, right: fs.BigIntStats) {
  return right.isFile() && right.nlink === 1n && left.dev === right.dev && left.ino === right.ino;
}

export function readProjectFile(root: string, relative: string): ProjectFile | undefined {
  let fd: number | undefined;
  try {
    const full = checkedPath(root, relative);
    const first = fs.lstatSync(full, { bigint: true });
    if (!first.isFile() || first.nlink !== 1n || path.relative(full, fs.realpathSync.native(full))) return;
    fd = fs.openSync(full, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!sameFile(first, opened) || opened.size > BigInt(INSPECTION_LIMIT)) return;
    const data = Buffer.alloc(Number(opened.size) + 1);
    let bytes = 0;
    while (bytes < data.length) {
      const read = fs.readSync(fd, data, bytes, data.length - bytes, bytes);
      if (read === 0) break;
      bytes += read;
    }
    const last = fs.fstatSync(fd, { bigint: true });
    if (BigInt(bytes) !== opened.size || data.subarray(0, bytes).includes(0) ||
        last.mtimeNs !== opened.mtimeNs || last.ctimeNs !== opened.ctimeNs ||
        !sameFile(opened, fs.lstatSync(full, { bigint: true })) ||
        path.relative(full, fs.realpathSync.native(checkedPath(root, relative)))) return;
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data.subarray(0, bytes));
    return { text, mode: process.platform === 'win32' ? null : Number(opened.mode & 0o777n) };
  } catch {
    return;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function populateProject(root: string, copy: string | undefined, signal?: AbortSignal, limit = projectBytesLimit) {
  root = workspaceRoot(root);
  const originals = new Map<string, ProjectFile>();
  const index = scan(root, maxSnapshotEntries);
  const exclusions = { oversized: 0, unreadable: 0, capacity: 0, indexTruncated: index.truncated };
  let bytes = 0;
  let omitted = index.truncated;
  for (const file of index.files) {
    if (signal?.aborted) throw new Problem(409, 'tool_cancelled');
    if (file.bytes > INSPECTION_LIMIT) { exclusions.oversized++; omitted = true; continue; }
    if (bytes + file.bytes > limit) { exclusions.capacity++; omitted = true; continue; }
    const source = readProjectFile(root, file.path);
    const size = source ? Buffer.byteLength(source.text) : 0;
    if (!source || bytes + size > limit) {
      if (!source) exclusions.unreadable++;
      else exclusions.capacity++;
      omitted = true;
      continue;
    }
    if (copy !== undefined) {
      const dest = path.join(copy, file.path);
      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
      fs.writeFileSync(dest, source.text, { flag: 'wx', mode: 0o600 });
      if (source.mode !== null) fs.chmodSync(dest, source.mode | 0o600);
    }
    originals.set(file.path, source);
    bytes += size;
  }
  return { originals, omitted, coverage: { files: originals.size, bytes, exclusions } };
}

// Native runners terminate their processes before this walk begins.
export function readSandboxDirectory(root: string, textLimit = projectBytesLimit): SandboxSnapshot {
  root = workspaceRoot(root);
  const files = new Map<string, string>(), modes = new Map<string, number>();
  let omitted = false, entries = 0, bytes = 0;
  function walk(dir: string, prefix: string) {
    let children: fs.Dir;
    try {
      if (!fs.lstatSync(dir).isDirectory() || path.relative(dir, fs.realpathSync.native(dir))) {
        if (!prefix) throw new Problem(409, 'isolated_result_invalid');
        omitted = true;
        return;
      }
      children = fs.opendirSync(dir);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EACCES' && code !== 'EPERM' && code !== 'ENOENT') throw error;
      omitted = true;
      return;
    }
    try {
      for (let item = children.readSync(); item; item = children.readSync()) {
        if (++entries > maxSnapshotEntries) {
          omitted = true;
          break;
        }
        const relative = prefix + item.name;
        if (!isWorkspacePath(relative)) {
          omitted = true;
          continue;
        }
        if (item.isDirectory() && !item.isSymbolicLink()) {
          walk(path.join(dir, item.name), relative + '/');
          if (entries > maxSnapshotEntries) break;
          continue;
        }
        const source = item.isFile() && readProjectFile(root, relative);
        const size = source ? Buffer.byteLength(source.text) : 0;
        if (!source || bytes + size > textLimit) {
          omitted = true;
          continue;
        }
        bytes += size;
        files.set(relative, source.text);
        if (source.mode !== null) modes.set(relative, source.mode);
      }
    } finally {
      children.closeSync();
    }
  }
  walk(root, '');
  return { files, modes, omitted };
}
