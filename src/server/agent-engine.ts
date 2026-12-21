import { Problem, type Core, type Mode } from '../shared/contracts.js';
import { runAgentLoop, type AgentStepResult } from './agent-loop.js';
import {
  missingContext, preparePrompt, recordTurn, respond, scheduledReply,
  type Prepared, type ScheduledRequest, type Turn, type TurnRequest,
} from './assistant.js';
import { readObservedFile } from './read-targets.js';
import type { Store } from './store.js';
import type { TaskAttempt } from './tasks.js';
import { addWorkspaceGuide, prepareWorkspace, workspacePersona } from './workspace-prompt.js';
import { withWorkspaceEdits, type WorkspaceChanges } from './workspace-edits.js';

const conversationPersona='You are Narrow Signal Daily, a personal conversation assistant.';

// Capabilities come from the host-selected space. Validate before replay,
// file reads or plugin selection, including requests from older clients.
function checkedRequest<T extends TurnRequest>(core:Core, store:Store, request:T):T {
  const {raw,session,project,plugins}=request;
  if (request.store!==store || plugins.permissions.core!==core || session.project!==project.id)
    throw new Problem(400,'core_mode');
  if (core==='daily') {
    if (raw.mode!=='chat' || raw.files?.length || raw.taskId!==undefined || raw.editSources?.length ||
        raw.queuedInput!==undefined || raw.resumeMessage!==undefined || request.resumed) throw new Problem(400,'core_mode');
    // A client may retain workspace toggles when switching spaces.
    return {...request,raw:{...raw,editFromReads:undefined,restrictedCommands:false,workChecks:false}};
  }
  if (raw.mode!=='plan' && raw.mode!=='build') throw new Problem(400,'core_mode');
  return request;
}

type Input = {prepared:Prepared; attempt?:TaskAttempt};

function prepare(turn:TurnRequest,mode:Mode,preview:boolean):Input {
  if (mode!=='chat') return prepareWorkspace(turn,mode,preview);
  const companion=turn.store.companionId(turn.project.id)===turn.session.id;
  return {prepared:preparePrompt(turn,[
    conversationPersona,
    'Answer conversationally and focus on the current conversation. Do not edit files or create work tasks.',
    companion?'In this conversation you are the user’s Narrow Signal workspace companion. Keep a friendly, concise tone.':'',
  ],preview)};
}

async function opening(turn:TurnRequest,mode:Mode,preview:boolean,check:()=>void) {
  const input=prepare(turn,mode,preview);
  if (mode==='build') await addWorkspaceGuide(turn,input.prepared,check);
  return input;
}

async function execute(turn:Turn,mode:Mode):Promise<AgentStepResult|undefined> {
  const {prepared,attempt}=await opening(turn,mode,false,()=>turn.signal.throwIfAborted());
  turn.signal.throwIfAborted();
  const previous=turn.step?.prefix?.previous;
  if (previous?.patchFailure && !turn.step?.steer.length) {
    const retry=previous.patchFailure;
    // A rejected edit + verification can also contain multiple files.
    // Check every distinct target before charging for a repair attempt.
    const paths='batch' in retry ? retry.batch.map(item=>item.path) : [retry.path];
    for (const path of new Set(paths)) {
      if (previous.selected.get(path)!==prepared.selected.get(path)) throw new Problem(409,'file_changed',path);
      if (previous.selected.has(path)) continue;
      const observed=previous.workspace?.readTargets?.get(path);
      if (!observed) continue;
      const current=prepared.readTargets?.get(path);
      if (current?.version!==observed.version) throw new Problem(409,'file_changed',path);
      readObservedFile(turn,path,current);
    }
  }
  if (missingContext(turn,prepared)) {
    if (turn.resumed && turn.step?.index===turn.resumed.index) throw new Problem(413,'context_large');
    return;
  }
  const response=await respond(turn,prepared,candidate=>prepare(candidate,mode,false).prepared);
  const {parsed,result,contextUsage,selected}=response;
  // Commit once, synchronously with the last preflight checks. Tools and
  // automatic writes can only act on the exchange that was just recorded.
  function commit(changes?:WorkspaceChanges):AgentStepResult {
    const pluginBlocked=recordTurn(turn,response,changes?.edits,attempt,changes?.blocked.length);
    turn.signal.throwIfAborted();
    changes?.apply();
    return {
      text:parsed.text, omitted:contextUsage.omittedMessages, pluginBlocked, protocolErrors:parsed.invalidBlocks,
      review:Boolean(parsed.tasks.length), hasCalls:parsed.calls.length>0, truncated:result.truncated,
      native:mode!=='chat' && Boolean(result.calls?.length), files:[...selected.keys()],
      blocked:changes?.blocked,patchFailure:changes?.patchFailure,reviewIssue:changes?.reviewIssue,
    };
  }
  return mode==='build' ? withWorkspaceEdits(turn,response,commit) : commit();
}

// Bound entry points keep session data and credentials independent, including
// scheduled text-only requests which must never open a project or run tools.
export function bindAgent(core:Core,store:Store) {
  return {
    async context(request:TurnRequest) {
      const input=checkedRequest(core,store,request);
      return (await opening(input,input.raw.mode,true,()=>{})).prepared.budget;
    },
    async turn(request:Turn) {
      const input=checkedRequest(core,store,request);
      return runAgentLoop(input,step=>execute(step,input.raw.mode));
    },
    scheduledReply(request:ScheduledRequest) {
      return scheduledReply(request,core==='daily'?conversationPersona:workspacePersona);
    },
  };
}
