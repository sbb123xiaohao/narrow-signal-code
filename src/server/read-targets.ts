import { Problem } from '../shared/contracts.js';
import { digest, FILE_LIMIT, isWorkspacePath } from './files.js';
import { readProjectFile } from './sandbox-files.js';
import type { TurnRequest } from './assistant.js';
import type { Patch } from './patches.js';
import { isReadOnly } from './agent-controls.js';

type Fragment = {line:number;column:number;text:string};
type ReadTarget = {version:string;messages:Set<string>;fragments:Fragment[]};
export type ReadTargets = Map<string,ReadTarget>;

// Derive authority only from completed host operations in this exact run.
// A plugin may expose an alias for the host reader. Custom executors, search
// hits, quoted history and matching filenames are never source observations.
export function readTargets({store,session,step,raw}:TurnRequest) {
  const targets:ReadTargets=new Map();
  if (!step?.index || raw.mode!=='build' || !step.checkpoint.prompt.editFromReads || isReadOnly(store,session.id)) return targets;
  const rows=store.db.prepare(`SELECT s.step,c.message,c.output,c.args FROM agent_steps s JOIN plugin_calls c ON c.message=s.message
    WHERE s.run=? AND s.step<? AND c.session=? AND c.mode='build' AND c.status='done'
      AND c.runner_revision IS NULL AND c.gateway_target LIKE 'workspace:read-lines:%'
    ORDER BY s.step DESC,c.rowid DESC LIMIT 16`).all(step.run,step.index,session.id);
  const changed=new Map(store.db.prepare(`SELECT e.path,max(s.step) AS step FROM agent_steps s JOIN edits e ON e.message=s.message
    WHERE s.run=? AND e.status IN ('applied','undone') GROUP BY e.path`).all(step.run).map(row=>[String(row.path),Number(row.step)]));
  const seen=new Map<string,string>();
  for (const row of rows) {
    const {path}=JSON.parse(String(row.args));
    const {version,results,request}=JSON.parse(String(row.output??'null'))??{};
    if (!isWorkspacePath(path) || request?.path!==path || Number(row.step)<=(changed.get(path)??-1)) continue;
    // The latest read supersedes every earlier version, including when a
    // file grew beyond the editable size or the requested page was empty.
    if (!seen.has(path)) seen.set(path,version);
    if (!version || seen.get(path)!==version || !Array.isArray(results) ||
        (!results.length && version!==digest(''))) continue;
    const target=targets.get(path)??{version,messages:new Set<string>(),fragments:[] as Fragment[]};
    target.messages.add(String(row.message));
    target.fragments.push(...results);
    targets.set(path,target);
  }
  return targets;
}

export function assertReadGrant({plugins,project,session}:TurnRequest,target:ReadTarget) {
  for (const message of target.messages) plugins.assertContinuation(project.id,session.id,message);
}

// Retrying a proposal must not silently adopt a different file version.
export function readObservedFile(turn:TurnRequest,path:string,target:ReadTarget) {
  assertReadGrant(turn,target);
  const file=readProjectFile(turn.project.root,path);
  if (!file || Buffer.byteLength(file.text)>FILE_LIMIT || digest(file.text)!==target.version)
    throw new Problem(409,'file_changed',path);
  return file;
}

// A partial page enables exact replacements inside that page only. Keep the
// full local snapshot out of model inputs, histories and unrelated plugins.
export function observedSource(turn:TurnRequest,path:string,target:ReadTarget,patches:Patch[],custom:boolean) {
  const file=readObservedFile(turn,path,target);
  const text=file.text.replace(/\r\n?/g,'\n');
  const starts=[0];
  for(let i=0;i<text.length;i++) if(text[i]==='\n') starts.push(i+1);
  const covered=new Uint8Array(text.length);
  for(const fragment of target.fragments) {
    const at=starts[fragment.line-1]+fragment.column-1;
    if(!Number.isSafeInteger(at) || !text.startsWith(fragment.text,at)) throw new Problem(409,'file_changed',path);
    const end=at+fragment.text.length;
    covered.fill(1,at,end+(text[end]==='\n'?1:0));
  }
  // A replacement runtime receives the whole source. A full-file proposal
  // also requires every byte to have been returned by the reader.
  if (!covered.includes(0)) return {source:file.text,complete:true};
  if (custom || !patches.length) throw new Problem(409,'edit_scope',path);
  for(const patch of patches) {
    const anchor=patch.oldText.replace(/\r\n?/g,'\n');
    const at=text.indexOf(anchor);
    if(at<0 || covered.subarray(at,at+anchor.length).includes(0)) throw new Problem(409,'edit_scope',path);
  }
  return {source:file.text,complete:false};
}
