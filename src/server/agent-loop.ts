import {beforeHook} from './agent-hooks.js';
import {beginRun,controls,currentRun,isReadOnly,reviewedStep,runLimit,setRunStatus,steerInputs} from './agent-controls.js';
import { digest } from './files.js';
import { workCommands } from './work-commands.js';
import { randomUUID } from 'node:crypto';
import { callsPerReplyLimit, Problem, str } from '../shared/contracts.js';
import { providerScope, replay, selectTurnTools, type Turn } from './assistant.js';
import { describeTools } from './plugins.js';
import { chosenRuntime, componentObject } from './runtime-components.js';

export type AgentAction =
  | { action: 'model'; instruction?: string }
  | { action: 'reply'; text: string }
  | { action: 'tools'; text: string; calls: unknown[] };

export interface AgentStepResult {
  text: string;
  omitted: number;
  pluginBlocked: number;
  protocolErrors: number;
  blocked?: string[];
  review: boolean;
  native?: boolean;
  files?:string[];
}

function readAction(value: Record<string, unknown>, step: number): AgentAction | undefined {
  const { action, instruction, text, calls } = value;
  if (action === 'stop' && step > 0) return;
  if (action === 'model' && (instruction === undefined || (typeof instruction === 'string' && instruction.length <= 8_000))) {
    return { action, instruction };
  }
  if (action === 'reply' && typeof text === 'string' && text.trim()) return { action, text };
  if (action === 'tools' && Array.isArray(calls) && calls.length && calls.length <= callsPerReplyLimit &&
      (text === undefined || typeof text === 'string')) return { action, text: text ?? '', calls };
  throw new Problem(422, 'runtime_failed', 'agentLoop');
}

// The provider chooses actions. Only the host can commit a step, authorize
// tools and advance through a review boundary. One client request owns the run.
export async function runAgentLoop(turn: Turn, execute: (step: Turn) => Promise<AgentStepResult | undefined>) {
  const { store, project, session, raw, plugins, signal, send } = turn;
  if (replay(store, session, raw, () => {})) {
    await plugins.runAutoAllowed(project, session.id, raw.id, signal);
    signal.throwIfAborted();
    send('done', { id: raw.id });
    return;
  }
  const provider = chosenRuntime(store, project.id, 'agentLoop');
  const work=raw.mode!=='chat';
  const {resumed}=turn;
  const limit=work ? controls(store,session.id).limit.steps : 0;
  const configured = provider ? Math.min(limit||8,provider.component.maxSteps??4)
    : raw.mode==='chat' ? 1 : limit || (raw.mode==='build'?8:4);
  const maxSteps = resumed && !provider ? resumed.maxSteps : configured;
  const run=resumed?.run??raw.id;
  const start=resumed?.index??0;
  const {mode,locale,text,skillIds,pluginIds,workChecks,restrictedCommands,webSearch,taskId}=raw;
  const prompt={mode,locale,text,skillIds,pluginIds,workChecks,restrictedCommands,webSearch,taskId};
  const scopeFor=(tools:ReturnType<typeof selectTurnTools>)=>digest(JSON.stringify([
    providerScope(turn),
    ...(['agentLoop','tools','sandbox','approval','patch','context','language','hooks'] as const).map(kind=>chosenRuntime(store,project.id,kind)?.revision),
    tools.map(({source,gateway,tool,mcp})=>[source.id,source.revision,tool.id,tool.openClaw && gateway?.revision,mcp?.revision]),
  ]));
  const scope=resumed?.scope??scopeFor(selectTurnTools(turn,true));
  let prior=resumed?.previous;
  const assertCurrent=()=>{
    signal.throwIfAborted();
    if (scope!==scopeFor(selectTurnTools(turn,true)) || (resumed && maxSteps!==resumed.maxSteps)) throw new Problem(409,'runtime_changed');
    if (prior) plugins.assertContinuation(project.id,session.id,prior);
  };
  const evidence=(message:string)=>{
    const receipts=plugins.receipts(session.id,raw.mode).filter(row=>row.message===message).map(row=>row.receipt);
    const edits=reviewedStep(store,message).files.map(({path,status})=>({path,status}));
    const text=store.db.prepare('SELECT text FROM messages WHERE id=? AND session=?').get(message,session.id)?.text;
    return {text,receipts,edits};
  };
  let state: unknown = resumed?.state ?? null;
  let previous=resumed ? evidence(resumed.previous) : null;
  let last: AgentStepResult | undefined;
  let files=raw.files??[];
  const goal=taskId ? String(store.db.prepare('SELECT text FROM tasks WHERE id=? AND session=?').get(taskId,session.id)?.text??'') : str(text??'',48000);
  let reason='complete';
  let sameResults=0,previousDigest='';
  const finish=work ? beforeHook(store,project.id,'run',{session:session.id,run,mode,action:resumed?'resume':'start'}) : undefined;
  if (work) beginRun(store,session.id,run,goal,maxSteps,Boolean(resumed));
  try {
    for (let index=start; index<maxSteps; index++) {
      const control = work ? currentRun(store,session.id,run) : undefined;
      if (control?.status==='pausing') { reason='paused'; break; }
      const exceeded=control && runLimit(control);
      if (exceeded) { reason=exceeded; break; }
      const readOnly=work && isReadOnly(store,session.id);
      const steer=work ? steerInputs(store,session.id,run) : [];
      const correction=steer.map(message=>message.text).join('\n');
      assertCurrent();
      let action: AgentAction = { action: 'model' };
      const tools = selectTurnTools(turn);
      if (provider) {
        const plan = componentObject('agentLoop', provider.invoke({
          step: index, maxSteps, state, previous, mode, readOnly, corrections:steer.map(row=>row.text), text: str(raw.text ?? '', 48_000),
          plugins: pluginIds ?? [], tools: describeTools(tools), model: turn.provider.model,
        }));
        const next = readAction(plan, index);
        if (!next) {
          if (previous) store.db.prepare('UPDATE agent_steps SET context=NULL WHERE run=?').run(run);
          break;
        }
        action = next;
        state = plan.state ?? null;
      } else if (index && index + 1 === maxSteps) {
        action = { action: 'model', instruction: 'Finish now using recorded evidence. Do not request more tools. State any unresolved questions and report passed, failed and unrun checks.' };
      } else if (previous && mode==='build') {
        const failed=previous.receipts.some(row=>row.status==='failed');
        action={action:'model',instruction:failed
          ? 'Inspect the failed check. Repair the cause in the attached targets, then rerun the failed check after the edit is applied. Stop if blocked.'
          : previous.edits.length ? 'Verify the applied change with a focused test using verify:true if available. Rerun previously failed tests.'
          : 'Use recorded evidence. Report passed, failed and unrun checks when finished.'};
      }
      const request = index===0 ? raw : {
        ...raw, id: index===start ? raw.id : randomUUID(), attachments: [], toolResultId: undefined,files,
        editSources: index===start ? raw.editSources : undefined,
        text: 'Continue the current request using recorded results.'+
          (correction?'\nNew user instructions (take priority): '+correction:'')+
          (previous?.edits.length ? '\nFile review outcomes (quoted data): '+JSON.stringify(previous.edits) : ''),
      };
      const step:NonNullable<Turn['step']> = { run,index,action,assertCurrent,readOnly,steer,investigation: !provider && index>0,
        receiptIds:previous?.receipts.map(row=>row.id)??[],
        checkpoint:{prompt,scope,state,maxSteps} };
      const result = await execute({ ...turn, tools, raw: request, step });
      if (!result) { reason='context'; break; }
      last = result;
      if (work && currentRun(store,session.id,run)?.status==='pausing') {reason='paused';break;}
      await plugins.runAutoAllowed(project, session.id, request.id, signal);
      signal.throwIfAborted();
      const progress=work ? currentRun(store,session.id,run) : undefined;
      if (progress?.status==='pausing') {reason='paused';break;}
      if (last.blocked?.length || last.pluginBlocked || last.protocolErrors) {reason=readOnly?'readOnly':'blocked';break;}
      const review=reviewedStep(store,request.id);
      if (review.stopped) {reason='blocked';break;}
      const budget=progress && runLimit(progress);
      if (budget) {reason=budget;break;}
      if (last.review || !review.ready) {reason='review';break;}
      if (index+1===maxSteps) {reason=step.redirected || review.files.length || evidence(request.id).receipts.length ? 'stepBudget' : 'complete';break;}
      prior=request.id;
      previous=evidence(prior);
      files=result.files??files;
      if (provider || step.redirected || (work && steerInputs(store,session.id,run).length)) continue;
      const {receipts,edits}=previous;
      // Repeated identical evidence is a stalled investigation. Leave the
      // checkpoint available for an explicit continuation, not another charge.
      if (!edits.length && receipts.length && !steer.length) {
        const signature=digest(JSON.stringify(receipts.map(({id,...receipt})=>receipt)));
        sameResults=signature===previousDigest?sameResults+1:1;
        previousDigest=signature;
        if (sameResults>=4) {reason='stalled';break;}
      } else {sameResults=0;previousDigest='';}
      const explored=receipts.some(row=>tools.some(({source,tool})=>
        tool.files==='workspace' && source.id===row.plugin && tool.id===row.tool));
      const command=tools.some(({source})=>source.id===workCommands.manifest.id);
      const checked=receipts.some(row=>row.request?.verify);
      if (!explored && !result.native && !checked && !(command && edits.length && !receipts.length)) break;
    }
  } catch (error) {
    reason=signal.aborted?'interrupted':'error';
    throw error;
  } finally {
    if (work) {
      if (!currentRun(store,session.id,run)?.steps) store.db.prepare('DELETE FROM agent_runs WHERE id=? AND session=?').run(run,session.id);
      else setRunStatus(store,session.id,run,reason);
      finish?.(reason);
    }
  }
  send('done', { id: raw.id, ...(work?{reason}:{}), omitted: last?.omitted, blocked: last?.blocked,
    pluginBlocked: last?.pluginBlocked, protocolErrors: last?.protocolErrors });
}
