import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { safeStorage } from 'electron';
import type { Core } from '../shared/contracts.js';
import type { ModelVault, RememberedKey } from '../server/model-vault.js';

export function desktopModelVault(userData: string, workspace: string): ModelVault {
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
      if (!info.isFile() || info.size>524_288) throw Error('Invalid key store');
      const entries = JSON.parse(safeStorage.decryptString(fs.readFileSync(file(core))));
      if (!Array.isArray(entries) || entries.length>64) throw Error('Invalid key store');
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
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const tmp = file(core)+'.'+randomUUID()+'.tmp';
    try {
      fs.writeFileSync(tmp,safeStorage.encryptString(JSON.stringify([...entries])),{mode:0o600,flag:'wx'});
      fs.renameSync(tmp,file(core));
    } finally { fs.rmSync(tmp,{force:true}); }
  }};
}
