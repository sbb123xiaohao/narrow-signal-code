import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { SafeStorage } from 'electron';
import type { Core } from '../shared/contracts.js';
import type { ChatGptProtection } from '../server/chatgpt-plan-store.js';
import { providerLimit, type ModelVault, type RememberedKey } from '../server/model-vault.js';

export function desktopPlanProtection(safeStorage:SafeStorage):ChatGptProtection|undefined {
  if (process.platform!=='win32' || !safeStorage.isEncryptionAvailable()) return;
  return {
    encrypt:text=>safeStorage.encryptString(text).toString('base64'),
    decrypt:text=>safeStorage.decryptString(Buffer.from(text,'base64')),
  };
}

// All providers plus the separate web search credential share one file per core.
const maxEntries = providerLimit + 1;
const maxBytes = 4 * 1024 * 1024;
export function desktopModelVault(userData: string, workspace: string, safeStorage: SafeStorage): ModelVault {
  const dir = path.join(userData,'model-keys',createHash('sha256').update(workspace).digest('hex').slice(0,24));
  const file = (core:Core) => path.join(dir,core+'.bin');
  const supported = () => safeStorage.isEncryptionAvailable() &&
    (process.platform!=='linux' || !['basic_text','unknown'].includes(safeStorage.getSelectedStorageBackend()));
  function read(core:Core, strict=false) {
    const values = new Map<string,RememberedKey>();
    if (!supported()) return values;
    try {
      const info = fs.lstatSync(file(core),{throwIfNoEntry:false});
      if (!info) return values;
      if (!info.isFile() || info.size>maxBytes) throw Error('Invalid key store');
      const entries = JSON.parse(safeStorage.decryptString(fs.readFileSync(file(core))));
      if (!Array.isArray(entries) || entries.length>maxEntries) throw Error('Invalid key store');
      for (const [id,entry] of entries) {
        if (typeof id!=='string' || typeof entry?.base!=='string' || typeof entry?.key!=='string') throw Error('Invalid key store');
        values.set(id,entry);
      }
    } catch (error) {
      if (strict) throw error;
      values.clear();
    }
    return values;
  }
  return { supported, read, set(core,id,entry) {
    if (!supported()) {
      if (entry || fs.existsSync(file(core))) throw Error('Protected key store unavailable');
      return;
    }
    const entries = read(core,true);
    if (entry) entries.set(id,entry);
    else if (!entries.delete(id)) return;
    if (!entries.size) { fs.rmSync(file(core),{force:true}); return; }
    if (entries.size>maxEntries) throw Error('Key store full');
    const contents=safeStorage.encryptString(JSON.stringify([...entries]));
    if (contents.length>maxBytes) throw Error('Key store full');
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const tmp = file(core)+'.'+randomUUID()+'.tmp';
    try {
      fs.writeFileSync(tmp,contents,{mode:0o600,flag:'wx'});
      fs.renameSync(tmp,file(core));
    } finally { fs.rmSync(tmp,{force:true}); }
  }};
}
