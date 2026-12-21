import { lstatSync } from 'node:fs';
import { checkedPath, digest, FILE_LIMIT } from './files.js';
import { readProjectFile, type ProjectFile } from './sandbox-files.js';
import type { Store } from './store.js';

// Recognize only stand-alone instructions for literal checks. The result
// is a key for matching a recorded command, never input to the executor.
// Avoid guessing at shell syntax, alternatives or prose mentioning a command.
export function requestedChecks(text:string):string[] {
  if (text.length>4096 || text.includes('```') || text.includes('~~~')) return [];
  const requested=new Set<string>();
  for (const clause of text.split(/(?:[.!;][ \t]+|[。！；\r\n]+)/)) {
    const match=/^(?:(?:then |please )?(run|verify with|test with) |(?:请|然后|再|最后)?(运行|执行|验证)\s*)(.+)$/i.exec(clause.trim());
    if (!match) continue;
    const raw=match[3].trim().replace(/[.!;]$/,'');
    const command=raw.startsWith('`') && raw.endsWith('`') ? raw.slice(1,-1) : raw;
    if (!command || command.length>320 || !/^[\w./-]+(?:[ \t]+[\w@./:=+-]+)*$/.test(command)) continue;
    const [program,...argv]=command.split(/[ \t]+/);
    if (argv.length>64 || /^(?:-|\.{1,2}$)/.test(program)) continue;
    const explicit=/^(?:verify with|test with|验证)$/i.test(match[1]??match[2]);
    if (raw!==command) {
      if (!explicit && !/(?:^|[\s/._:-])(?:pytest|unittest|tests?|lint|check|build|typecheck|verify)(?:$|[\s/._:-])/i.test(command)) continue;
    } else {
      // Unquoted prose is ambiguous. Accept only complete conventional
      // check invocations with no trailing words or shell operators.
      const runner=/^(?:npm|pnpm|yarn|bun|cargo|go|make|deno) (?:run )?(?:test|lint|check|build|typecheck)(?: --?[\w-]+)*$/i;
      const script=/^(?:python3?|node|bun) (?:--?[\w-]+ )*(?:[\w./-]+\/)?(?:tests?[._-][\w.-]+|[\w.-]+[._-]tests?)\.(?:py|[cm]?[jt]s)$/i;
      if (!runner.test(command) && !script.test(command)) continue;
    }
    requested.add(program+' '+JSON.stringify(argv));
    if (requested.size>3) return [];
  }
  return [...requested];
}

// Only the files changed by this run are covered. A test can pass in a
// sandbox while an outside editor changes a target at the project root.
// Fingerprint the original seed, never the command's output directory.
export function editedSnapshot(store:Store,run:string,read:(path:string)=>ProjectFile|undefined) {
  const rows=store.db.prepare(`SELECT DISTINCT e.path FROM edits e JOIN agent_steps s ON s.message=e.message
    WHERE s.run=? AND e.status IN ('applied','undone') ORDER BY e.path LIMIT 65`).all(run);
  if (!rows.length) return;
  if (rows.length>64) return null;
  const versions=[];
  for (const row of rows) {
    const path=String(row.path);
    const file=read(path);
    if (file && Buffer.byteLength(file.text)>FILE_LIMIT) return null;
    versions.push([path,file?.mode,file && digest(file.text)]);
  }
  return digest(JSON.stringify(versions));
}

export function currentSnapshot(store:Store,session:string,run:string) {
  const project=store.db.prepare('SELECT p.root FROM sessions s JOIN projects p ON p.id=s.project WHERE s.id=?').get(session);
  if (!project) return;
  const root=String(project.root);
  try {
    return editedSnapshot(store,run,path=>{
      const stat=lstatSync(checkedPath(root,path),{throwIfNoEntry:false});
      if (!stat) return;
      if (stat.isFile() && stat.size<=FILE_LIMIT) {
        const file=readProjectFile(root,path);
        if (file) return file;
      }
      // A symlink, unreadable path or directory is never evidence of deletion.
      throw Error('changed');
    });
  } catch { return null; }
}
