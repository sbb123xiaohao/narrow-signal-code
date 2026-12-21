import { currentRun,reviewedStep,runLimit } from './agent-controls.js';
import { Problem, type ReviewIssue, type SessionView } from '../shared/contracts.js';
import type { Prompt } from './assistant.js';
import type { Store } from './store.js';
import { digest, readSource } from './files.js';
import { parseRestrictedCommand, workCommands } from './work-commands.js';
import { currentSnapshot } from './verification.js';

export interface Checkpoint {
  prompt: Pick<Prompt,'mode'|'locale'|'text'|'skillIds'|'pluginIds'|'workChecks'|'restrictedCommands'|'webSearch'|'taskId'|'editFromReads'>;
  files: [string,string][];
  scope: string;
  state: unknown;
  maxSteps: number;
  editCallIds?: string[];
  requestedChecks?: string[];
  checkFromStep?: number;
  verificationReminder?: boolean;
  editReminder?: boolean;
  reviewIssues?:ReviewIssue[];
}
type Step = {message:string;run:string;step:number;context:string|null};
type Check = NonNullable<SessionView['agent']>['checks'][number];

function latestStep(store:Store, session:string) {
  return store.db.prepare(`SELECT * FROM agent_steps WHERE message=(
    SELECT id FROM messages WHERE session=? ORDER BY rowid DESC LIMIT 1)`).get(session) as Step|undefined;
}

export function agentView(store:Store, session:string, checkFromStep=0):SessionView['agent'] {
  const row=latestStep(store,session);
  if (!row) return;
  const record:Checkpoint|Pick<Checkpoint,'reviewIssues'>|undefined=row.context ? JSON.parse(row.context) : undefined;
  const checkpoint=record && 'prompt' in record ? record : undefined;
  const reviewed=reviewedStep(store,row.message);
  const task=checkpoint?.prompt.taskId;
  const run=currentRun(store,session,row.run);
  const active=checkpoint && row.step+1<checkpoint.maxSteps && (!run || !runLimit(run)) &&
    (!task || store.db.prepare("SELECT 1 FROM task_runs WHERE id=? AND task=? AND status='review'").get(row.message,task));
  const checks:Check[]=[];
  let snapshot:string|null|undefined;
  const {latest:changed,undone}=store.db.prepare(`SELECT max(s.step) AS latest,max(e.status='undone') AS undone
    FROM edits e JOIN agent_steps s ON s.message=e.message
    WHERE s.run=? AND e.status IN ('applied','undone')`).get(row.run)!;
  for (const item of store.db.prepare(`SELECT c.id,c.args,c.status,c.error,c.output,s.step FROM plugin_calls c JOIN agent_steps s ON s.message=c.message
    WHERE s.run=? AND c.plugin=? AND s.step>=? ORDER BY s.step,c.rowid`).all(row.run,workCommands.manifest.id,checkFromStep)) {
    const args=JSON.parse(String(item.args));
    if (args.verify!==true) continue;
    const output=item.output ? JSON.parse(String(item.output)) : undefined;
    const checked=output?.coverage?.editedSnapshot;
    const incomplete=Boolean(output?.projectFilesOmitted || output?.changesOmitted || checked===null);
    // Without a snapshot there is no evidence whether an undo was before
    // or after this check. New checks can actually verify restored files.
    let outdated=changed!==null && (Number(changed)>=Number(item.step) || (Boolean(undone) && typeof checked!=='string'));
    if (!outdated && typeof checked==='string') {
      if (snapshot===undefined) snapshot=currentSnapshot(store,session,row.run)??null;
      outdated=checked!==snapshot;
    }
    checks.push({incomplete,id:String(item.id),command:args.program+' '+JSON.stringify(parseRestrictedCommand(args)?.args??args.argv),
      status:item.status==='done' && !item.error ? (incomplete ? 'partial' : 'passed') : item.error==='isolated_exit' ? 'failed'
        : item.error==='isolated_timeout' ? 'timeout' : ['tool_cancelled','tool_interrupted'].includes(String(item.error)) ? 'cancelled' : 'unverified',
      outdated});
  }
  return {message:row.message,step:row.step+1,checks,changed:changed!==null,
    reviewIssue:record?.reviewIssues?.find(issue=>reviewed.files.some(edit=>edit.status==='pending'&&edit.path===issue.path)),
    resume:active && !reviewed.stopped ? {mode:checkpoint.prompt.mode,ready:reviewed.ready,
      lastApproval:reviewed.lastApproval,taskId:task,files:checkpoint.files.map(([path])=>path),
      pluginIds:checkpoint.prompt.pluginIds??[],webSearch:checkpoint.prompt.webSearch===true,
      editFromReads:checkpoint.prompt.editFromReads===true,
      workChecks:checkpoint.prompt.workChecks===true,restrictedCommands:checkpoint.prompt.restrictedCommands===true} : undefined};
}

export function resumeStep(store:Store,session:string,root:string,request:Prompt) {
  const step=latestStep(store,session);
  if (!step?.context || step.message!==request.resumeMessage || !agentView(store,session)?.resume?.ready)
    throw new Problem(409,'task_changed');
  const checkpoint:Checkpoint=JSON.parse(step.context);
  const {prompt,scope,maxSteps,state}=checkpoint;
  if (request.mode!==prompt.mode || step.step+1>=maxSteps) throw new Problem(409,'task_changed');
  const versions=new Map(checkpoint.files);
  for (const edit of reviewedStep(store,step.message).files) {
    const path=String(edit.path);
    if (versions.has(path)) {
      if (edit.after===null) versions.delete(path);
      else versions.set(path,digest(String(edit.after)));
    }
  }
  for (const [path,version] of versions) {
    if (digest(readSource(root,path)!)!==version) throw new Problem(409,'file_changed',path);
  }
  // Resuming may narrow the original scope, never promote old inspections.
  const raw:Prompt={...prompt,editFromReads:prompt.editFromReads && request.editFromReads!==false,
    files:[...versions.keys()],id:request.id,attachments:[],editSources:request.editSources};
  return {raw,scope,maxSteps,state,run:step.run,index:step.step+1,previous:step.message,
    editCallIds:checkpoint.editCallIds,requestedChecks:checkpoint.requestedChecks,
    checkFromStep:checkpoint.checkFromStep,verificationReminder:checkpoint.verificationReminder,editReminder:checkpoint.editReminder};
}
