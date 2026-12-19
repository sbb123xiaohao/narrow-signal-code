import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {Problem} from '../shared/contracts.js';
import type {WorktreeInfo,GitPreview} from '../shared/git.js';
import {digest} from './files.js';
import type {Store} from './store.js';
import {GitClient,nulList,diffFlags,samePath,preview,oid} from './git-client.js';

type State=Awaited<ReturnType<GitClient['state']>>;
type Managed={id:string;root:string;branch:string;parent_branch:string;base:string;git_dir:string};

export async function worktrees(store:Store,project:string,git:GitClient) {
  const managed=store.db.prepare('SELECT * FROM managed_worktrees WHERE project=?').all(project) as unknown as Managed[];
  const data=await git.run(['worktree','list','--porcelain','-z']);
  const result:WorktreeInfo[]=[];
  for(const record of data.split('\0\0')) {
    const fields=nulList(record);
    const value=(prefix:string)=>fields.find(field=>field.startsWith(prefix))?.slice(prefix.length);
    const dir=value('worktree ');
    if(!dir || !path.isAbsolute(dir)) continue;
    const root=path.normalize(dir);
    const branch=value('branch refs/heads/')??'';
    const link=managed.find(row=>samePath(root,row.root)&&row.branch===branch);
    result.push({root,branch,head:value('HEAD ')??'',current:samePath(root,git.root),
      locked:fields.some(item=>item==='locked'||item.startsWith('locked ')),missing:!fs.existsSync(root),
      ...(link?{id:link.id,base:link.base}:{})});
  }
  return result;
}

export async function addTree(store:Store,project:string,git:GitClient,state:State,branch:string,signal:AbortSignal){
  if(!state.branch || !state.head) throw new Problem(409,'git_branch');
  const id=randomUUID(),root=path.join(path.dirname(git.root),path.basename(git.root)+'-ns-'+id.slice(0,12));
  if (fs.lstatSync(root,{throwIfNoEntry:false})) throw new Problem(409,'git_changed');
  await git.run(['worktree','add','--no-track','-b',branch,'--',root,state.head]);
  const child=await new GitClient(root,signal).verify();
  const identity=await child.identity();
  if(!samePath(child.common,git.common)||identity.branch!==branch||identity.head!==state.head)
    throw new Problem(409,'git_changed');
  store.db.prepare(`INSERT INTO managed_worktrees(id,project,root,branch,base,parent_branch,git_dir)
    VALUES(?,?,?,?,?,?,?)`).run(id,project,root,branch,state.head,state.branch,child.gitDir);
  return {id,root,branch};
}

// Verify both sides and their association with the registered worktree.
// A path, branch name or hash supplied by a client is never a deletion target.
export async function inspectTree(store:Store,project:string,git:GitClient,state:State,id:string,signal:AbortSignal){
  const row=store.db.prepare('SELECT * FROM managed_worktrees WHERE id=? AND project=?').get(id,project) as Managed|undefined;
  const entry=(await worktrees(store,project,git)).find(item=>item.id===id);
  if(!row || !entry || entry.missing || entry.current || !samePath(path.dirname(row.root),path.dirname(git.root)) ||
      !path.basename(row.root).endsWith('-ns-'+id.slice(0,12))) throw new Problem(409,'git_tree_changed');
  const child=await new GitClient(row.root,signal).verify();
  const target=await child.state();
  if(!samePath(child.common,git.common)||!samePath(row.git_dir,child.gitDir)||target.branch!==row.branch||
     target.head!==entry.head||!oid(target.head)) throw new Problem(409,'git_tree_changed');
  const ignored=Boolean(await child.run(['ls-files','--others','--ignored','--exclude-standard','-z']));
  const dirty=!!target.changes.length||!!target.operation;
  const canRemove=!entry.locked&&!dirty&&!ignored;
  const base=state.head ? (await git.run(['merge-base',state.head,target.head],[1])).trim():'';
  const canMerge=!entry.locked && !dirty && !state.operation && !state.changes.length && state.branch===row.parent_branch &&
    !!base && base===state.head && target.head!==state.head;
  const version=digest(JSON.stringify([state.version,target.version,row.id,ignored,entry.locked,child.gitDir]));
  const from=canMerge?state.head:row.base;
  const files=nulList(await git.run(['diff','--name-only','-z',...diffFlags,from,target.head,'--']));
  const diff=await git.run(['diff',...diffFlags,from,target.head,'--']);
  const result:GitPreview={...preview(diff),source:target.head,base:from,dirty,ignored,canMerge,canRemove,version,files};
  return {result,row};
}

export async function finishTree(store:Store,project:string,git:GitClient,action:'merge'|'remove',
  checked:Awaited<ReturnType<typeof inspectTree>>,version:unknown){
  const {row,result}=checked;
  if(!version || version!==result.version) throw new Problem(409,'git_changed');
  if(action==='merge'){
    if (!result.canMerge || !result.source) throw new Problem(409,'git_merge_blocked');
    await git.run(['merge','--ff-only','--no-edit','--no-overwrite-ignore',result.source]);
  } else {
    if(!result.canRemove) throw new Problem(409,'git_remove_blocked');
    await git.run(['worktree','remove','--',row.root]);
    store.db.prepare('DELETE FROM managed_worktrees WHERE project=? AND id=?').run(project,row.id);
  }
}
