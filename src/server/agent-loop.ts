import { digest } from './files.js';
import { reviewedStep } from './agent-progress.js';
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
  const maxSteps = provider ? provider.component.maxSteps ?? 4 : raw.mode==='chat' ? 1 : raw.mode==='build' ? 8 : 4;
  const {resumed}=turn;
  const run=resumed?.run??raw.id;
  const start=resumed?.index??0;
  const {mode,locale,text,skillIds,pluginIds,workChecks,restrictedCommands,webSearch,taskId}=raw;
  const prompt={mode,locale,text,skillIds,pluginIds,workChecks,restrictedCommands,webSearch,taskId};
  const scopeFor=(tools:ReturnType<typeof selectTurnTools>)=>digest(JSON.stringify([
    providerScope(turn),
    ...(['agentLoop','tools','sandbox','approval','patch'] as const).map(kind=>chosenRuntime(store,project.id,kind)?.revision),
    tools.map(({source,gateway,tool,mcp})=>[source.id,source.revision,tool.id,tool.openClaw && gateway?.revision,mcp?.revision]),
  ]));
  const scope=resumed?.scope??scopeFor(selectTurnTools(turn));
  let prior=resumed?.previous;
  const assertCurrent=()=>{
    signal.throwIfAborted();
    if (scope!==scopeFor(selectTurnTools(turn)) || (resumed && maxSteps!==resumed.maxSteps)) throw new Problem(409,'runtime_changed');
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
  for (let index=start; index<maxSteps; index++) {
    assertCurrent();
    let action: AgentAction = { action: 'model' };
    const tools = selectTurnTools(turn);
    if (provider) {
      const plan = componentObject('agentLoop', provider.invoke({
        step: index, maxSteps, state, previous, mode, text: str(raw.text ?? '', 48_000),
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
        (previous?.edits.length ? '\nFile review outcomes (quoted data): '+JSON.stringify(previous.edits) : ''),
    };
    const step = { run,index,action,assertCurrent,investigation: !provider && index>0,
      receiptIds:previous?.receipts.map(row=>row.id)??[],
      checkpoint:{prompt,scope,state,maxSteps} };
    const result = await execute({ ...turn, tools, raw: request, step });
    if (!result) break;
    last = result;
    await plugins.runAutoAllowed(project, session.id, request.id, signal);
    signal.throwIfAborted();
    if (index+1===maxSteps || last.review || last.blocked?.length || last.pluginBlocked || last.protocolErrors) break;
    const review=reviewedStep(store,request.id);
    if (!review.ready) break;
    prior=request.id;
    previous=evidence(prior);
    files=result.files??files;
    if (provider) continue;
    const {receipts,edits}=previous;
    const explored=receipts.some(row=>tools.some(({source,tool})=>
      tool.files==='workspace' && source.id===row.plugin && tool.id===row.tool));
    const command=tools.some(({source})=>source.id===workCommands.manifest.id);
    const checked=receipts.some(row=>row.request?.verify);
    if (!explored && !result.native && !checked && !(command && edits.length && !receipts.length)) break;
  }
  send('done', { id: raw.id, omitted: last?.omitted, blocked: last?.blocked,
    pluginBlocked: last?.pluginBlocked, protocolErrors: last?.protocolErrors });
}
