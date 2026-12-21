import { randomUUID } from 'node:crypto';
import { Problem, type Edit, type ReviewIssue } from '../shared/contracts.js';
import { redirectIfChanged, type Turn, type respond } from './assistant.js';
import { currentRun, isReadOnly } from './agent-controls.js';
import { isVerificationCall } from './work-commands.js';
import { anchorFailure, batchFailure, batchProposal, isBatchProposal, isCreateProposal, isEditProposal, patchFile,
  type EditIssue, type Patch, type PatchFailure } from './patches.js';
import { assertReadGrant, observedSource } from './read-targets.js';
import { newSyntaxIssues } from './language-navigation.js';
import { chosenRuntime } from './runtime-components.js';
import { checkedPath, readSource } from './files.js';
import { applyAutomaticEdits } from './edits.js';

type Response = Awaited<ReturnType<typeof respond>>;

// Preflight and application straddle the exchange transaction. Recheck the
// live approval setting and pause state on both sides of the commit.
export type WorkspaceChanges = {
  edits:Edit[];
  blocked:string[];
  patchFailure?:PatchFailure;
  reviewIssue?:ReviewIssue;
  apply():void;
};

export async function withWorkspaceEdits<T>(turn:Turn, response:Response, commit:(changes:WorkspaceChanges)=>T) {
  const {raw,project,store,session,settings}=turn;
  const {selected}=response;
  const blocked: string[] = [], edits: Edit[] = [];
  const seen = new Map<string,string>();
  const readOnly=isReadOnly(store,session.id);
  if (readOnly) {
    blocked.push(...response.parsed.edits.map(edit=>edit.path),...response.parsed.patches.map(edit=>edit.path));
    response.parsed.edits=[];
    response.parsed.patches=[];
  }
  const proposals=[...response.parsed.edits];
  const originals=new Map(selected);
  const creating=new Set(response.result.calls?.filter(isCreateProposal).map(call=>call.args.path));
  let patchFailure:PatchFailure|undefined=response.rejected,reviewIssue:ReviewIssue|undefined;
  if (patchFailure) blocked.push(patchFailure.path);
  const hunks=new Map<string,Patch[]>();
  for (const patch of response.parsed.patches) {
    const group=hunks.get(patch.path)??[];
    group.push(patch);
    hunks.set(patch.path,group);
  }
  const patchProvider=hunks.size && chosenRuntime(store,project.id,'patch');
  const calls=response.result.calls;
  const grouped=Boolean(calls?.length===1 && isBatchProposal(calls[0]));
  const patches=response.parsed.patches;
  const retryable=!patchProvider && patches.length>0 && (grouped || calls?.every(isEditProposal));
  let allVisible=true;
  const conflicts=new Map<number,EditIssue>();
  const correctable=new Set<string>();
  for (const [path,group] of hunks) {
    let complete=selected.has(path);
    const target=response.readTargets?.get(path);
    if (!complete && target) {
      try {
        const observed=observedSource(turn,path,target,group,Boolean(patchProvider));
        originals.set(path,observed.source);
        complete=observed.complete;
        if (!complete) allVisible=false;
      }
      catch { blocked.push(path);continue; }
    }
    const source=originals.get(path);
    if (source===undefined || proposals.some(edit=>edit.path===path)) {
      blocked.push(path);
      continue;
    }
    try {
      if (readSource(project.root,path)!==source) throw new Problem(409,'file_changed');
      const replacements=group.map(({oldText,newText})=>({oldText,newText}));
      proposals.push({path,content:patchFile(store,project.id,{path,source,patches:replacements})});
    } catch (error) {
      if (error instanceof Problem && error.code==='runtime_failed') throw error;
      if (retryable && complete && error instanceof Problem && error.code==='changed') {
        // One path can own several hunks, interleaved with other paths.
        // Only a concrete mismatch justifies another attempt. Overlap alone
        // is not an anchor error, and may not be resolved by reordering.
        for (const patch of group) {
          const conflict=anchorFailure(source,patch,patches.length>1 || !selected.has(path));
          if (!conflict) continue;
          conflicts.set(patches.indexOf(patch),conflict);
          correctable.add(path);
        }
      }
      blocked.push(path);
    }
  }
  for (const edit of proposals) {
    try {
      checkedPath(project.root, edit.path);
      const target=response.readTargets?.get(edit.path);
      if (!originals.has(edit.path) && target && !creating.has(edit.path))
        originals.set(edit.path,observedSource(turn,edit.path,target,[],false).source);
      const before = originals.get(edit.path) ?? null;
      if (creating.has(edit.path) && (before!==null || seen.has(edit.path))) {
        blocked.push(edit.path);
        continue;
      }
      if (seen.has(edit.path)) {
        if (seen.get(edit.path)!==edit.content) blocked.push(edit.path);
        continue;
      }
      if (before===null && readSource(project.root, edit.path, true) !== null) {
        blocked.push(edit.path);
        continue;
      }
      seen.set(edit.path,edit.content);
      if (before !== edit.content) edits.push({id: randomUUID(), session: session.id, path: edit.path, before, after: edit.content, status: 'pending'});
    } catch { blocked.push(edit.path); }
  }
  if (retryable && conflicts.size && blocked.length===correctable.size && !response.parsed.invalidBlocks) {
    patchFailure=patches.length===1 ? conflicts.get(0) : batchFailure(patches,conflicts,grouped);
  }
  // Restoring the file's line endings or combining several hunks can
  // cancel a proposed change. Judge the final batch, not each hunk.
  if (seen.size && !edits.length && !blocked.length && !response.parsed.invalidBlocks) {
    blocked.push(...seen.keys());
    if (retryable) {
      patches.forEach(({path},i)=>conflicts.set(i,{path,error:'unchanged'}));
      patchFailure=patches.length===1 ? conflicts.get(0) : batchFailure(patches,conflicts,grouped);
    }
  }
  if ((hunks.size || creating.size || response.readTargets) && (blocked.length || response.parsed.invalidBlocks)) edits.length=0;
  if (edits.length && response.parsed.calls.some(isVerificationCall))
    throw new Problem(502,'provider_format');
  const automatic=()=>settings.approval!=='manual' && store.settings().approval!=='manual' &&
    currentRun(store,session.id,turn.step?.run)?.status!=='pausing';
  if (edits.length && !blocked.length && !response.parsed.invalidBlocks && automatic()) {
    const {step,signal}=turn;
    const issues=await newSyntaxIssues(patchProvider?edits.filter(edit=>!hunks.has(edit.path)):edits,()=>signal.throwIfAborted());
    reviewIssue=issues[0];
    signal.throwIfAborted();
    if (redirectIfChanged(turn,response.result,response.parsed)) {
      edits.length=0;
      reviewIssue=undefined;
    } else {
      step?.assertCurrent?.();
      // Syntax preflight yielded to the event loop. Some targets may have
      // been read several steps before the immediately preceding operation.
      for (const edit of edits) {
        const target=response.readTargets?.get(edit.path);
        if (target && !selected.has(edit.path)) assertReadGrant(turn,target);
      }
      if (reviewIssue && step) {
        if (retryable && allVisible && issues.every(issue=>issue.line) && automatic() &&
            step.canCorrectPatch && step.prefix?.previous?.message===raw.id) {
          // The parser reports a file-level diagnostic, so show it once
          // for each affected file even when several hunks share the file.
          for (const diagnostic of issues) {
            const index=patches.findIndex(patch=>patch.path===diagnostic.path);
            conflicts.set(index,{path:diagnostic.path,error:'syntax_error',diagnostic});
          }
          patchFailure=patches.length===1 ? conflicts.get(0) : batchFailure(patches,conflicts,grouped);
          blocked.push(...issues.map(issue=>issue.path));
          edits.length=0;
          reviewIssue=undefined;
        } else step.checkpoint.reviewIssues=issues;
      }
    }
  }
  return commit({edits,blocked,patchFailure,reviewIssue,apply(){
    if (!edits.length || reviewIssue || !automatic()) return;
    try {
      if(blocked.length || response.parsed.invalidBlocks)throw new Problem(409,'changed');
      applyAutomaticEdits(store,project.root,session.id,raw.id,edits.map(edit=>edit.id));
    } catch {
      blocked.push(...edits.map(edit=>edit.path));
    }
  }});
}
