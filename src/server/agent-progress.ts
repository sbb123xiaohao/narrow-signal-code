import { Problem, type SessionView } from '../shared/contracts.js';
import type { Prompt } from './assistant.js';
import type { Store } from './store.js';
import { digest, readSource } from './files.js';
import { workCommands } from './work-commands.js';

export interface Checkpoint {
  prompt: Pick<Prompt,'mode'|'locale'|'text'|'skillIds'|'pluginIds'|'workChecks'|'restrictedCommands'|'webSearch'|'taskId'>;
  files: [string,string][];
  scope: string;
  state: unknown;
  maxSteps: number;
}
type Step = {message:string;run:string;step:number;context:string|null};
type Check = NonNullable<SessionView['agent']>['checks'][number];

function latestStep(store:Store, session:string) {
  return store.db.prepare(`SELECT * FROM agent_steps WHERE message=(
    SELECT id FROM messages WHERE session=? ORDER BY rowid DESC LIMIT 1)`).get(session) as Step|undefined;
}

export function reviewedStep(store:Store, message:string) {
  const files=store.db.prepare('SELECT path,status,after FROM edits WHERE message=? ORDER BY rowid').all(message);
  const calls=store.db.prepare('SELECT id,status,error FROM plugin_calls WHERE message=? ORDER BY rowid').all(message);
  const pending=calls.filter(row=>row.status==='pending'||row.status==='running');
  const stopped=files.some(row=>row.status==='rejected'||row.status==='undone') ||
    calls.some(row=>row.status==='rejected'||(row.status==='failed' && row.error!=='isolated_exit'));
  const waiting=files.some(row=>row.status==='pending');
  return {files,stopped,ready:!stopped && !waiting && !pending.length,
    lastApproval:!stopped && !waiting && pending.length===1 ? String(pending[0].id) : undefined};
}

export function agentView(store:Store, session:string):SessionView['agent'] {
  const row=latestStep(store,session);
  if (!row) return;
  const checkpoint:Checkpoint|undefined=row.context ? JSON.parse(row.context) : undefined;
  const reviewed=reviewedStep(store,row.message);
  const task=checkpoint?.prompt.taskId;
  const active=checkpoint && (!task || store.db.prepare("SELECT 1 FROM task_runs WHERE id=? AND task=? AND status='review'").get(row.message,task));
  const checks:Check[]=[];
  const changed=store.db.prepare(`SELECT max(CASE WHEN e.status='undone' THEN ? ELSE s.step END) AS latest FROM edits e JOIN agent_steps s ON s.message=e.message
    WHERE s.run=? AND e.status IN ('applied','undone')`).get(row.step,row.run)?.latest;
  for (const item of store.db.prepare(`SELECT c.id,c.args,c.status,c.error,s.step FROM plugin_calls c JOIN agent_steps s ON s.message=c.message
    WHERE s.run=? AND c.plugin=? ORDER BY s.step,c.rowid`).all(row.run,workCommands.manifest.id)) {
    const args=JSON.parse(String(item.args));
    if (args.verify!==true) continue;
    checks.push({id:String(item.id),command:args.program+' '+JSON.stringify(args.argv),
      status:item.status==='done' && !item.error ? 'passed' : item.error==='isolated_exit' ? 'failed' : 'unverified',
      outdated:changed!==null && Number(changed)>=Number(item.step)});
  }
  return {message:row.message,step:row.step+1,checks,changed:changed!==null,
    resume:active && !reviewed.stopped ? {mode:checkpoint.prompt.mode,ready:reviewed.ready,
      lastApproval:reviewed.lastApproval,taskId:task,files:checkpoint.files.map(([path])=>path),
      pluginIds:checkpoint.prompt.pluginIds??[],webSearch:checkpoint.prompt.webSearch===true,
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
  const raw:Prompt={...prompt,files:[...versions.keys()],id:request.id,attachments:[],editSources:request.editSources};
  return {raw,scope,maxSteps,state,run:step.run,index:step.step+1,previous:step.message};
}
