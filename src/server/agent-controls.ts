import {randomUUID} from 'node:crypto';
import {Problem,nonempty,requiredText,type AgentControl,type AgentInput,type AgentLimit,type AgentRun} from '../shared/contracts.js';
import {workspaceToolSource} from '../shared/plugins.js';
import type {Store} from './store.js';
import type {SessionRuns} from './session-runs.js';

export function isReadOnly(store:Store,session:string){
  return Boolean(store.db.prepare('SELECT read_only FROM agent_controls WHERE session=?').get(session)?.read_only);
}

function limits(row?:Record<string,unknown>):AgentLimit {
  return {steps:Number(row?.step_limit??0),tokens:Number(row?.token_limit??0),usd:Number(row?.cost_limit??0)};
}

function pending(store:Store,session:string){
  return store.db.prepare('SELECT id,run,kind,text,created FROM agent_inputs WHERE session=? ORDER BY rowid').all(session) as unknown as AgentInput[];
}

export function currentRun(store:Store,session:string,id?:string):AgentRun|undefined{
  const row=store.db.prepare('SELECT * FROM agent_runs WHERE session=? AND (? IS NULL OR id=?) ORDER BY rowid DESC LIMIT 1')
    .get(session,id??null,id??null);
  if (!row) return;
  const usage=store.db.prepare(`SELECT count(*) AS steps,sum(coalesce(m.input,0)+coalesce(m.output,0)) AS tokens,
    sum(m.cost) AS usd,max(m.model<>'Agent' AND (m.input IS NULL OR m.output IS NULL)) AS unknownTokens,
    max(m.model<>'Agent' AND m.cost IS NULL) AS unknownCost FROM agent_steps s JOIN messages m ON m.id=s.message
    WHERE s.run=? AND m.session=?`).get(row.id,session)!;
  let status=String(row.status);
  if (status==='review') {
    const step=store.db.prepare("SELECT message,json_type(context,'$.prompt') AS resumable FROM agent_steps WHERE run=? ORDER BY step DESC LIMIT 1").get(row.id);
    if (step) {
      const reviewed=reviewedStep(store,String(step.message));
      const plan=store.db.prepare('SELECT status FROM plans WHERE id=? AND session=?').get(step.message,session);
      if (reviewed.stopped || plan?.status==='rejected') status='blocked';
      else if (reviewed.ready && plan?.status!=='pending')
        status=Number(usage.steps)>=Number(row.step_limit)&&!plan?'stepBudget':step.resumable?'ready':'complete';
    }
  }
  return {id:String(row.id),goal:String(row.goal),status,limit:limits(row),steps:Number(usage.steps),
    tokens:Number(usage.tokens),usd:Number(usage.usd),unknownTokens:Boolean(usage.unknownTokens),unknownCost:Boolean(usage.unknownCost)};
}

export function controls(store:Store,session:string):AgentControl{
  const row=store.db.prepare('SELECT * FROM agent_controls WHERE session=?').get(session);
  return {readOnly:Boolean(row?.read_only),limit:limits(row),inputs:pending(store,session),run:currentRun(store,session)};
}

function readLimit(value:unknown,ceiling:number,integer=true) {
  if(typeof value!=='number' || !Number.isFinite(value) || value<0 || value>ceiling || (integer && !Number.isInteger(value)))
    throw new Problem(400,'invalid_input');
  return value;
}

export function changeControls(store:Store,runs:SessionRuns,session:string,request:Record<string,unknown>){
  const {action,text,run,readOnly}=request;
  const state=controls(store,session);
  const busy=runs.has(session);
  const active=busy && state.run && state.run.id===run && state.run.status==='running';
  const insert=(kind:'steer'|'queue',value:string)=>{
    if (state.inputs.length>=32) throw new Problem(409,'queue_full');
    store.db.prepare('INSERT INTO agent_inputs(id,session,run,kind,text,created) VALUES(?,?,?,?,?,?)')
      .run(randomUUID(),session,kind==='steer'?String(run):null,kind,value,Date.now());
  };
  store.tx(()=>{
    if (action==='configure') {
      if(typeof readOnly!=='boolean') throw new Problem(400,'invalid_input');
      const steps=readLimit(request.steps??state.limit.steps,32);
      const tokens=readLimit(request.tokens??state.limit.tokens,1000000000);
      const usd=readLimit(request.usd??state.limit.usd,1000000,false);
      if (busy && ((!readOnly && state.readOnly) || steps!==state.limit.steps || tokens!==state.limit.tokens || usd!==state.limit.usd))
        throw new Problem(409,'session_busy');
      store.db.prepare('INSERT OR REPLACE INTO agent_controls(session,read_only,step_limit,token_limit,cost_limit) VALUES(?,?,?,?,?)')
        .run(session,Number(readOnly),steps,tokens,usd);
      if (readOnly && !state.readOnly) {
        // A later unlock must never revive an approval from before the lock.
        store.db.prepare("UPDATE edits SET status='rejected' WHERE session=? AND status='pending'").run(session);
        store.db.prepare(`UPDATE plugin_calls SET status='rejected',error='agent_readonly',decision='deny' WHERE session=?
          AND status='pending' AND (plugin<>? OR runner_revision IS NOT NULL)`).run(session,workspaceToolSource);
      }
    } else if (action==='queue') insert('queue',requiredText(text,4000));
    else if (action==='remove') {
      const id=nonempty(request.id,64);
      const item=state.inputs.find(item=>item.id===id);
      if (!item || (busy && item.kind==='steer' && item.run===state.run?.id)) throw new Problem(409,'task_changed');
      store.db.prepare('DELETE FROM agent_inputs WHERE session=? AND id=?').run(session,id);
    } else if (action==='steer'||action==='pause') {
      if (!active) throw new Problem(409,'task_changed');
      if (action==='steer') insert('steer',requiredText(text,4000));
      else setRunStatus(store,session,String(run),'pausing');
    } else throw new Problem(400,'invalid_input');
  });
  if(action==='configure' && readOnly && !state.readOnly &&
    store.db.prepare("SELECT 1 FROM plugin_calls WHERE session=? AND status='running' AND (plugin<>? OR runner_revision IS NOT NULL)").get(session,workspaceToolSource))
    runs.cancel(session);
  return controls(store,session);
}

export function beginRun(store:Store,session:string,id:string,goal:string,maxSteps:number,resume:boolean){
  const limit=controls(store,session).limit;
  if (resume) {
    if (currentRun(store,session,id)) {
      setRunStatus(store,session,id,'running');
      return;
    }
  }
  store.db.prepare(`INSERT INTO agent_runs(id,session,goal,status,step_limit,token_limit,cost_limit,started,updated)
    VALUES(?,?,?,'running',?,?,?,?,?)`).run(id,session,goal,maxSteps,limit.tokens,limit.usd,Date.now(),Date.now());
}

export function setRunStatus(store:Store,session:string,id:string,status:string){
  store.db.prepare('UPDATE agent_runs SET status=?,updated=? WHERE session=? AND id=?').run(status,Date.now(),session,id);
}

export function runLimit(run:AgentRun){
  const {limit}=run;
  if (limit.tokens && run.unknownTokens || limit.usd && run.unknownCost) return 'unknownUsage';
  if (limit.tokens && run.tokens>=limit.tokens) return 'tokenBudget';
  if (limit.usd && run.usd>=limit.usd) return 'costBudget';
}

export function steerInputs(store:Store,session:string,id:string){
  return pending(store,session).filter(item=>item.kind==='steer' && item.run===id);
}

export function consumeInput(store:Store,session:string,id:string){
  if (!store.db.prepare('DELETE FROM agent_inputs WHERE session=? AND id=?').run(session,id).changes)
    throw new Problem(409,'task_changed');
}

export function reviewedStep(store:Store, message:string, allowReadCorrection=false) {
  const files=store.db.prepare('SELECT path,status,after FROM edits WHERE message=? ORDER BY rowid').all(message);
  const calls=store.db.prepare('SELECT id,status,error,mode,plugin,tool,runner_revision,decision FROM plugin_calls WHERE message=? ORDER BY rowid').all(message);
  const pending=calls.filter(row=>row.status==='pending'||row.status==='running');
  // A parallel read gets the same single correction as a lone read. Every
  // sibling must be an auto-approved host inspection, including successes.
  const correctable=allowReadCorrection && !files.length && calls.some(row=>row.status==='failed') &&
    calls.every(read=>{
      if (read.mode!=='build' || read.plugin!==workspaceToolSource ||
          read.runner_revision!==null || read.decision!=='auto_allow') return false;
      if (read.status!=='failed') return read.status==='done';
      return (['read-lines','list-symbols','compare-files'].includes(String(read.tool)) &&
        ['file_missing','inspection_large','not_text'].includes(String(read.error))) ||
        (read.tool==='navigate-code' && read.error==='invalid_input');
    });
  const stopped=files.some(row=>row.status==='rejected'||row.status==='undone') ||
    (!correctable && calls.some(row=>row.status==='rejected'||(row.status==='failed' && row.error!=='isolated_exit')));
  const waiting=files.some(row=>row.status==='pending');
  return {files,hasCalls:calls.length>0,stopped,correctable,ready:!stopped && !waiting && !pending.length,
    lastApproval:!stopped && !waiting && pending.length===1 ? String(pending[0].id) : undefined};
}
