import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Problem,nonempty,str,type Project} from '../shared/contracts.js';
import type {GitSnapshot} from '../shared/git.js';
import {isReadOnly} from './agent-controls.js';
import {beforeHook} from './agent-hooks.js';
import {ensureEditRecovery} from './edit-batches.js';
import {GitClient,diffFlags,preview} from './git-client.js';
import {addTree,finishTree,inspectTree,worktrees} from './git-worktrees.js';
import {readProjectFile} from './sandbox-files.js';
import type {Store} from './store.js';
import type {SessionRuns} from './session-runs.js';

const locks=new Set<string>();
export const gitBusy=(id:string)=>locks.has(id);
const actions=['init','status','diff','stage','unstage','commit','branch','switch','create','preview','merge','remove'];
type State=Awaited<ReturnType<GitClient['state']>>;
type Body=Record<string,unknown>;

async function snapshot(store:Store,project:string,git:GitClient,state:State):Promise<GitSnapshot>{
  const branches=await git.branches(),history=await git.history(state.head);
  const trees=await worktrees(store,project,git);
  return {...state,branches,history,worktrees:trees};
}

async function filePreview(git:GitClient,state:State,body:Body){
  const file=state.changes.find(item=>item.path===body.path);
  if (!file) throw new Problem(409,'git_changed');
  if(file.untracked){
    const source=readProjectFile(git.root,file.path);
    if(!source) throw new Problem(415,'git_preview_unavailable');
    return preview(source.text.split('\n').map(line=>'+'+line).join('\n'));
  }
  return preview(await git.run(['diff',...diffFlags,...(body.staged===true?['--cached']:[]),'--',file.path]));
}

async function modifyIndex(git:GitClient,state:State,action:string,body:Body,paths:string[]){
  if(!paths.length||paths.length>1000 || new Set(paths).size!==paths.length) throw new Problem(400,'invalid_input');
  for(const name of paths){
    const file=state.changes.find(item=>item.path===name);
    if(!file || (action==='stage'?!file.changed:!file.staged) || name.endsWith('/')) throw new Problem(409,'git_changed');
  }
  if(action==='commit'){
    if(state.changes.some(file=>file.conflict)||state.changes.filter(file=>file.staged).length!==paths.length)
      throw new Problem(409,'git_changed');
    const message=nonempty(body.message,4000);
    if(message.includes('\0')) throw new Problem(400,'invalid_input');
    // Commit the entire reviewed index, including partially staged files.
    // Passing pathspecs to commit would instead include unstaged edits.
    await git.run(['commit','-m',message]);
  } else if(action==='stage') await git.run(['add','--',...paths]);
  else if(state.head) await git.run(['reset','-q',state.head,'--',...paths]);
  else await git.run(['rm','--cached','--',...paths]);
}

export async function gitAction(store:Store,runs:SessionRuns,project:Project,session:string,body:Body,signal:AbortSignal){
  const action=nonempty(body.action,24);
  if(body.trusted!==true || !actions.includes(action)) throw new Problem(400,'git_trust');
  const write=!['status','diff','preview'].includes(action);
  if(write && body.confirm!==true) throw new Problem(400,'git_confirm');
  if(write && isReadOnly(store,session)) throw new Problem(403,'agent_readonly');
  const paths=Array.isArray(body.paths) ? body.paths.map(item=>str(item,4096)) : [];
  if(paths.length>1000 || paths.some(file=>file.includes('\0'))) throw new Problem(400,'invalid_input');
  const resources=[project.id];
  if(action==='merge'||action==='remove'||action==='preview'){
    const tree=store.db.prepare(`SELECT p.id FROM projects p JOIN managed_worktrees w ON w.root=p.root
      WHERE w.project=? AND w.id=?`).get(project.id,nonempty(body.id,64));
    if(tree) resources.push(String(tree.id));
  }
  for(const id of resources){
    if (gitBusy(id)||store.sessions(id).some(item=>runs.has(item.id))) throw new Problem(409,'git_busy');
    if(write) ensureEditRecovery(store,id);
  }
  for(const id of resources) locks.add(id);
  let finish:ReturnType<typeof beforeHook>|undefined;
  try {
    finish=beforeHook(store,project.id,'git',{session,action,paths});
    const git=new GitClient(project.root,signal);
    if(action==='init'){
      if(project.root===os.homedir()) throw new Problem(409,'git_root');
      for(let parent=project.root;;parent=path.dirname(parent)){
        if(fs.lstatSync(path.join(parent,'.git'),{throwIfNoEntry:false}) ||
          (fs.existsSync(path.join(parent,'HEAD')) && fs.existsSync(path.join(parent,'objects'))))
          throw new Problem(409,'git_nested');
        if(parent===path.dirname(parent)) break;
      }
      await git.run(['init','--initial-branch=main','.']);
      finish('done');
      return {ok:true};
    }
    await git.verify();
    const state=await git.state();
    if(action!=='status' && state.version!==body.version) throw new Problem(409,'git_changed');
    if(write && state.operation && action!=='remove') throw new Problem(409,'git_busy');
    let result:unknown;
    if(action==='status') result=await snapshot(store,project.id,git,state);
    else if(action==='diff') result=await filePreview(git,state,body);
    else if(action==='preview'||action==='merge'||action==='remove'){
      const tree=await inspectTree(store,project.id,git,state,nonempty(body.id,64),signal);
      if(action==='preview') result=tree.result;
      else await finishTree(store,project.id,git,action,tree,body.previewVersion);
    } else if(action==='stage'||action==='unstage'||action==='commit'){
      await modifyIndex(git,state,action,body,paths);
    } else {
      const branch=nonempty(body.branch,128);
      await git.checkBranch(branch);
      if(action==='create') result=await addTree(store,project.id,git,state,branch,signal);
      else {
        if (state.changes.length || !state.head) throw new Problem(409,'git_dirty');
        const exists=(await git.branches()).includes(branch);
        if (exists!==(action==='switch')) throw new Problem(400,'git_branch');
        await git.run(['switch','--no-guess','--no-overwrite-ignore',...(action==='branch'?['--no-track','-c']:[]),branch]);
      }
    }
    finish('done');
    return result??{ok:true};
  } catch(error){
    finish?.(signal.aborted?'cancelled':'failed');
    throw error;
  } finally {for(const id of resources) locks.delete(id);}
}
