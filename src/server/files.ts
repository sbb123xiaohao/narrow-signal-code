import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Problem, isPlainText } from '../shared/contracts.js';
import type { Edit, Overview, FileEntry } from '../shared/contracts.js';
import { syncDirectory } from './durable.js';

const ignoredDirs = new Set(['node_modules','vendor','dist','build','target','coverage','__pycache__','venv','.venv','out']);
const isPrivate = (part: string) => part.startsWith('.') || ignoredDirs.has(part.toLowerCase()) ||
  /^(id_rsa|id_ed25519|credentials?|secrets?|passwords?)(\.|$)|\.(pem|pfx|p12|key|sqlite3?|db|crt|keystore)$/i.test(part);
const allowedHidden = new Set(['.editorconfig','.gitignore','.gitattributes']);
const invalidPart = (part: string) => !part || part === '..' || part === '.' || /[\\:\x00-\x1f<>|?*"]/.test(part) ||
  /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part);
export const FILE_LIMIT = 128 * 1024;
// Large files are for inspection and verification, not implicit permission
// to attach, replace or store them as edits.
export const INSPECTION_LIMIT = 2 * 1024 * 1024;
const MAX_FILES = 1800;
export const digest = (text: string) => createHash('sha256').update(text).digest('hex');
function inside(root: string, full: string) {
  const rel = path.relative(root, full);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}
export function isWorkspacePath(relative: string): boolean {
  return typeof relative === 'string' && relative.length <= 500 && isPlainText(relative) && !path.isAbsolute(relative) &&
    relative.split('/').every(part => !invalidPart(part) && (!isPrivate(part) || allowedHidden.has(part)));
}

// Windows TEMP and pre-existing project records may use the short (8.3)
// spelling of an ancestor. Expand the trusted root only. A junction or an
// alias supplied as a relative file name must not expand the read scope.
export function workspaceRoot(root: string) {
  if (process.platform !== 'win32' || !root.includes('~')) return root;
  if (path.relative(root, fs.realpathSync(root)) || fs.lstatSync(root).isSymbolicLink())
    throw new Problem(403, 'invalid_path');
  return fs.realpathSync.native(root);
}

export function checkedPath(root: string, rel: string): string {
  if (!isWorkspacePath(rel)) throw new Problem(400, 'invalid_path');
  root = workspaceRoot(root);
  let dest = root;
  const parts = rel.split('/');
  for (const [index,part] of parts.entries()) {
    dest = path.join(dest, part);
    const stat = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw new Problem(403, 'invalid_path');
    if (stat.isFile() && index < parts.length-1) throw new Problem(409,'file_changed',rel);
    // Node's JS realpath walks every ancestor for every segment on Windows.
    // The native result also exposes short names and redirected components.
    if (process.platform === 'win32' ? path.relative(dest, fs.realpathSync.native(dest))
        : !inside(root, fs.realpathSync(dest))) throw new Problem(403, 'invalid_path');
  }
  return dest;
}
export function exactFileName(full: string) {
  try { return fs.readdirSync(path.dirname(full)).includes(path.basename(full)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export function renameName(relative: string) {
  return path.posix.dirname(relative) + '/' + path.posix.basename(relative).normalize('NFC').toLowerCase();
}

export function readSource(root: string, rel: string, missing = false, exactName = false): string | null {
  const full = checkedPath(root, rel);
  if (missing && exactName && !exactFileName(full)) return null;
  const s = fs.statSync(full, { throwIfNoEntry: false });
  if (!s && missing) return null;
  if (!s?.isFile()) throw new Problem(404, 'file_missing');
  if (s.size > FILE_LIMIT) throw new Problem(413, 'file_large');
  const data = fs.readFileSync(full);
  if (data.length > FILE_LIMIT || data.includes(0)) throw new Problem(415, 'not_text');
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data); }
  catch { throw new Problem(415, 'not_text'); }
}
export function scan(root: string, limit = MAX_FILES): Pick<Overview, 'files' | 'branch' | 'truncated'> {
  const files: FileEntry[] = [];
  let truncated = false; let directories = 0;
  function walk(dir: string, prefix: string, depth: number) {
    if (depth > 12 || ++directories > 2500) { truncated = true; return; }
    let rows: fs.Dirent[];
    try { rows = fs.readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name,'en')); }
    catch { truncated = true; return; }
    for (const item of rows) {
      if (files.length >= limit) { truncated = true; return; }
      if (invalidPart(item.name) || (isPrivate(item.name) && !allowedHidden.has(item.name)) || item.isSymbolicLink()) continue;
      const rel = prefix ? prefix + '/' + item.name : item.name;
      if (!isWorkspacePath(rel)) { truncated = true; continue; }
      const absolute = path.join(dir, item.name);
      if (item.isDirectory()) walk(absolute, rel, depth + 1);
      else if (item.isFile()) {
        // An unreadable file in the automatic overview must not abort a turn.
        try {
          const bytes = fs.statSync(absolute,{throwIfNoEntry:false})?.size;
          if (bytes !== undefined) files.push({ path: rel, bytes });
        } catch { truncated = true; }
      }
    }
  }
  walk(root,'',0);
  let branch = '';
  try {
    const head = path.join(root,'.git','HEAD');
    if (fs.realpathSync(head) === head && fs.statSync(head).size < 300) {
      branch = fs.readFileSync(head,'utf8').trim().replace(/^ref: refs\/heads\//,'');
      if (/^[a-f0-9]{40,64}$/.test(branch)) branch = branch.slice(0,8);
    }
  } catch { /* A folder can be used without a Git repository. */ }
  return { files, branch, truncated };
}
type FileChange=Pick<Edit,'path'|'before'>&{after:string|null};

export function checkEdit(root: string, edit: FileChange, undo: boolean, exactName = false) {
  const expected = undo ? edit.after : edit.before;
  const wanted = undo ? edit.before : edit.after;
  const current = readSource(root, edit.path, true, exactName);
  if (current !== wanted && current !== expected) throw new Problem(409, 'file_changed', edit.path);
  return current;
}
export function writeEdit(root: string, edit: FileChange, undo = false, options?: { mode?: number; temp?: string; exactName?: boolean }) {
  const wanted = undo ? edit.before : edit.after;
  if (checkEdit(root, edit, undo, options?.exactName) === wanted) return false;
  const full = checkedPath(root, edit.path);
  const parent = path.dirname(full);
  if (wanted === null) { fs.unlinkSync(full); syncDirectory(parent); return true; }
  const created = fs.mkdirSync(parent, {recursive: true});
  if (created) {
    for (let dir = parent; dir !== root && (dir===created||inside(created,dir)); dir = path.dirname(dir)) {
      syncDirectory(path.dirname(dir));
    }
  }
  checkedPath(root, edit.path);
  const temp = path.join(parent, options?.temp??'.nuvora-' + randomUUID() + '.tmp');
  try {
    const mode = options?.mode ?? fs.statSync(full,{throwIfNoEntry:false})?.mode;
    const fd=fs.openSync(temp,'wx',mode??0o644);
    try{
      fs.writeFileSync(fd,wanted);
      if(mode!==undefined)fs.fchmodSync(fd,mode&0o777);
      fs.fsyncSync(fd);
    }finally{fs.closeSync(fd);}
    if (checkEdit(root, edit, undo, options?.exactName) === wanted) return false;
    // Link a new spelling into place without replacing an existing folded alias.
    if (options?.exactName && !exactFileName(full)) fs.linkSync(temp, full);
    else fs.renameSync(temp,full);
    syncDirectory(parent);
    return true;
  } finally { fs.rmSync(temp,{force:true}); }
}
