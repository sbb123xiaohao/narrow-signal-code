import { Problem, requiredText, storedText, type ChatMessage } from './contracts.js';
import { readCache } from './cache-usage.js';
import { sessionItemLimit } from './session-archive.js';

export const syncBackupBytes = 2_500_000;
const invalid = () => new Problem(400, 'sync_backup_invalid');
const token = (value:unknown) => typeof value==='number' && Number.isSafeInteger(value) && value>=0 ? value : null;
function object(value:unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string,unknown>;
}
function label(value:unknown, max:number) {
  return requiredText(value,max,'sync_backup_invalid');
}

function message(value:unknown):Omit<ChatMessage,'id'|'session'|'parts'> {
  const raw = object(value);
  const {role, cost} = raw;
  const created = raw.created ?? Date.now();
  if ((role!=='user' && role!=='assistant') || typeof created!=='number' ||
      !Number.isSafeInteger(created) || Math.abs(created)>8.64e15) throw invalid();
  const input=token(raw.input);
  return {role,created,text:storedText(raw.text,500_000,'sync_backup_invalid'),
    origin:raw.origin == null || raw.origin==='' ? undefined : storedText(raw.origin,80,'sync_backup_invalid'),
    model:raw.model == null ? null : storedText(raw.model,160,'sync_backup_invalid'),
    input,output:token(raw.output),duration:token(raw.duration),cache:readCache(raw.cache,input),
    cost:typeof cost==='number' && Number.isFinite(cost) && cost>=0 ? cost : null};
}

// Both ends use the same version-1 contract, including pre-core Work
// snapshots which may have only the backup list's outer title.
export function readSyncBackup(value:unknown, fallbackTitle?:string) {
  const raw=object(value);
  const core=raw.core ?? 'work';
  const {messages,tasks}=raw;
  if (raw.version!==1 || (core!=='work' && core!=='daily') || !Array.isArray(messages) ||
      !Array.isArray(tasks) || (core==='daily' && tasks.length)) throw invalid();
  if (messages.length>sessionItemLimit || tasks.length>sessionItemLimit ||
      Buffer.byteLength(JSON.stringify(raw))>syncBackupBytes) throw new Problem(413,'sync_backup_large');
  return {core,title:label(raw.title ?? fallbackTitle,150),messages:messages.map(message),
    tasks:tasks.map(value=>{
      const task=object(value);
      if (task.done!==undefined && typeof task.done!=='boolean') throw invalid();
      return {text:label(task.text,400),done:task.done===true};
    })};
}
