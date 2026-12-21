import type { Store } from './store.js';
import { digest, readSource } from './files.js';

type Row = Record<string,unknown>;
type Writes = Map<string,string|null>;

export function collectWrites(saved:Writes,rows:Iterable<Row>) {
  for (const row of rows) if (row.status==='applied')
    saved.set(String(row.path),row.after===null?null:digest(String(row.after)));
}

// Restore the host's actual review outcomes. Never treat the file picker or
// a previous model response as evidence of a write.
export function resumedWrites(store:Store,session:string,run:string) {
  const saved:Writes=new Map();
  const rows=store.db.prepare(`SELECT e.path,e.after,e.status FROM edits e
    JOIN agent_steps s ON s.message=e.message WHERE s.run=? AND e.session=?
    AND e.status='applied' ORDER BY s.step,e.rowid`).iterate(run,session);
  collectWrites(saved,rows);
  return saved;
}

export function writesStillCurrent(root:string,saved:Writes) {
  for (const [path,version] of saved) {
    try {
      const content=readSource(root,path,true,version===null);
      if ((content===null?null:digest(content))!==version) return false;
    } catch { return false; }
  }
  return true;
}

// Narrowly recognize direct reports such as "Updated a.ts and b.ts".
// Do not infer obligations from file selection, source citations, or quoted
// instructions. A contradiction can prompt a review, never authorize a write.
export function unconfirmedWrites(reply:string,paths:Set<string>,saved:Writes) {
  const missing=new Set<string>();
  const known=[...paths].filter(Boolean).sort((a,b)=>b.length-a.length);
  if (!known.length || reply.length>8192) return [];
  let fenced=false;
  for (const line of reply.split('\n')) {
    if (/^\s*(?:```|~~~)/.test(line)) {fenced=!fenced;continue;}
    if (fenced || /^(?: {4}|\t)/.test(line)) continue;
    const claim=/^\s*(?:[-*] )?(?:(?:(?:i|we)(?:'ve| have)? )?(?:updated|edited|modified|changed|rewrote|created)\s+(?:files?\s+)?|(?:我|我们)?已(?:经)?(?:修改|更新|创建|改动|写入)(?:了)?(?:文件)?\s*)/i.exec(line);
    if (!claim) continue;
    let rest=line.slice(claim[0].length);
    while(rest) {
      rest=rest.replace(/^[:：\s`*"'“「]+/,'').replace(/^\.\//,'');
      const name=known.find(path=>rest.startsWith(path));
      if (!name) break;
      rest=rest.slice(name.length);
      if (!/^(?:$|[\s`*"'”」,，、。:：;；!！]|\.(?:$|\s)|和|与)/.test(rest)) break;
      // A comma can also begin a new clause about a reference.
      if (/^[`*"'”」]*\s*(?:(?:is|was|remains?|stays?|unchanged|untouched|not)\b|未|没|不|保持|无需|仍)/i.test(rest)) break;
      if (!saved.has(name)) missing.add(name);
      const join=/^[`*"'”」]*\s*(?:[,，、]\s*(?:and\s+)?|and\s+|和|与)/i.exec(rest);
      if (!join) break;
      rest=rest.slice(join[0].length);
    }
  }
  return [...missing];
}
