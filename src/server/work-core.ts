import { randomUUID } from 'node:crypto';
import { Problem, nonempty, str } from '../shared/contracts.js';
import type { Edit } from '../shared/contracts.js';
import { list, preparePrompt, recordTurn, respond, scheduledReply } from './assistant.js';
import { currentRun,isReadOnly } from './agent-controls.js';
import { runAgentLoop } from './agent-loop.js';
import type { Prompt, ScheduledRequest, Turn, TurnRequest } from './assistant.js';
import { isVerificationCall } from './work-commands.js';
import { patchFile, type Patch } from './patches.js';
import { checkedPath, digest, readSource, scan } from './files.js';
import { reviewEdits } from './edits.js';
import { prepareAttempt, previousAttemptContext } from './tasks.js';
import { explorationInstructions } from './workspace-tools.js';
import { projectInstructions } from './project-instructions.js';

const directions = {
  plan: 'Inspect the supplied context and propose actionable tasks with concrete outcomes. Do not edit files. When submitting tasks for review, put a tasks array of short strings in one final fenced nuvora JSON object. The user decides whether to add them.',
  build: 'Edit attached workspace files only. Ask to attach read targets first. One final fenced nuvora JSON object: {"patches":[{"path":"file","oldText":"unique exact text","newText":"replacement"}]} against current original, no overlap. For new files or rewrites use edits:[{"path":"file","content":"full text"}]. Report recorded changes and checks only. Stay on the selected TODO. User confirms completion.',
};
const persona='You are Narrow Signal Work, a locally hosted software development assistant.';

export function workScheduledReply(request:ScheduledRequest) {
  return scheduledReply(request,persona);
}

function workMode(raw: Prompt) {
  if (raw.mode !== 'plan' && raw.mode !== 'build') throw new Problem(400,'core_mode');
  return raw.mode;
}

function prepareWork(turn: TurnRequest, mode: 'plan' | 'build', preview: boolean) {
  const {raw,project,store,session}=turn;
  if (raw.taskId!==undefined && raw.mode!=='build') throw new Problem(400,'task_build');
  const attempt = raw.taskId===undefined ? undefined : prepareAttempt(store,session.id,nonempty(raw.taskId,80));
  const notes = attempt ? str(raw.text??'',48000).trim() : '';
  const request = {...turn,raw:{...raw,text:attempt ? notes||attempt.task.text : raw.text}};
  const files = [...new Set(list(raw.files ?? [], 12).map(file => nonempty(file, 500)))].sort();
  const versions=new Map<string,string>();
  for (const id of list(raw.editSources??[],12)) {
    const read=store.db.prepare(`SELECT output,args FROM plugin_calls WHERE session=? AND id=? AND status='done'
      AND mode IN ('plan','build') AND runner_revision IS NULL AND gateway_target LIKE 'workspace:read-lines:%'`).get(session.id,nonempty(id,64));
    if (!read?.output || mode!=='build') throw new Problem(400,'invalid_input');
    const {path}=JSON.parse(String(read.args));
    const {version}=JSON.parse(String(read.output));
    if (typeof version!=='string' || versions.has(path)) throw new Problem(400,'invalid_input');
    versions.set(path,version);
    if (!files.includes(path)) files.push(path);
  }
  if (files.length>12) throw new Problem(400,'invalid_input');
  const selected = new Map<string, string>();
  for (const file of files.sort()) {
    const source=readSource(project.root, file)!;
    if (versions.has(file) && digest(source)!==versions.get(file)) throw new Problem(409,'file_changed',file);
    selected.set(file,source);
  }
  const overview = scan(project.root);
  const tasks = attempt ? [] : store.db.prepare(`SELECT text,done FROM (
    SELECT text,done,position,rowid AS seq FROM tasks WHERE session=? ORDER BY done,position,rowid LIMIT 80
  ) ORDER BY position,seq`).all(session.id);
  const rules = projectInstructions(project.root, files);
  const details = attempt ? [
    'Current user-selected TODO: '+JSON.stringify(attempt.task.text),
    previousAttemptContext(store,attempt.task),
  ] : [];
  const prepare = (index:string) => preparePrompt(request, [
    persona,
    directions[mode],
    mode==='build' && turn.sandbox?.supported ?
      'After changes are applied run focused tests in the command sandbox. Mark verification commands with verify:true. Request tests separately from edits. Diagnose failures, repair, retest and report passed, failed and unrun checks.' : '',
    explorationInstructions,
    ...(mode === 'build' ? [turn.settings.approval !== 'manual'
      ? 'Narrow Signal can apply valid project text edits automatically within the current write authorization.'
      : 'The user reviews proposed text edits before Narrow Signal writes them.'] : []),
    'Project ' + JSON.stringify(project.name) + '.',
    rules.base,
  ], preview, selected, {
    index,
    taskList: attempt ? undefined : 'Accepted task list:\n' + JSON.stringify(tasks),
    details,
    instructions: rules.nested,
  });
  const paths=overview.files.slice(0,180).map(file=>JSON.stringify(file.path));
  const index='Current workspace file index (first 180):\n'+paths.join('\n');
  let prepared=prepare(index);
  if (prepared.budget.blocker && paths.length &&
      (typeof prepared.system==='string' || prepared.snapshot?.workspaceIndex===index)) {
    // The index is an automatic overview. Keep the requested files, task,
    // attachments and project instructions intact on small model windows.
    const header='Partial workspace file index:';
    const excessTokens=prepared.budget.estimatedInput-prepared.budget.inputLimit;
    // Cap the fallback at a quarter of the input budget so a short follow-up
    // can retain this index and the preceding exchange.
    const indexBytes=Math.min(Buffer.byteLength(index)-3*(excessTokens+1),Math.floor(prepared.budget.inputLimit*3/4));
    let bytes=indexBytes-Buffer.byteLength(header);
    const retained=[header];
    for (const path of paths) {
      bytes-=1+Buffer.byteLength(path);
      if (bytes<0) break;
      retained.push(path);
    }
    const compact=prepare(retained.length>1 ? retained.join('\n') : 'Workspace file index omitted for space.');
    if (!compact.budget.blocker || (prepared.budget.blocker==='current' && compact.budget.blocker==='history')) prepared=compact;
  }
  return {attempt,prepared};
}

export function workContext(turn: TurnRequest) {
  return prepareWork(turn,workMode(turn.raw),true).prepared.budget;
}

export async function workTurn(turn: Turn) {
  const mode=workMode(turn.raw);
  return runAgentLoop(turn, step => workStep(step,mode));
}

async function workStep(turn: Turn, mode: 'plan' | 'build') {
  const {raw,project,store,session,settings}=turn;
  const {attempt,prepared}=prepareWork(turn,mode,false);
  // An automatic follow-up needs both the original turn and its evidence.
  // If trimming removed either, leave the result available for manual use.
  if (turn.step?.investigation && !prepared.recovered &&
      (prepared.budget.blocker || prepared.inputs.length===1 || prepared.missingEvidence)) {
    if (turn.resumed && turn.step.index===turn.resumed.index) throw new Problem(413,'context_large');
    return;
  }
  const response=await respond(turn,prepared);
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
  const hunks=new Map<string,Patch[]>();
  for (const patch of response.parsed.patches) {
    const group=hunks.get(patch.path)??[];
    group.push(patch);
    hunks.set(patch.path,group);
  }
  for (const [path,group] of hunks) {
    const source=selected.get(path);
    if (source===undefined || proposals.some(edit=>edit.path===path)) {
      blocked.push(path);
      continue;
    }
    try {
      if (readSource(project.root,path)!==source) throw new Problem(409,'file_changed');
      const patches=group.map(({oldText,newText})=>({oldText,newText}));
      proposals.push({path,content:patchFile(store,project.id,{path,source,patches})});
    } catch (error) {
      if (error instanceof Problem && error.code==='runtime_failed') throw error;
      blocked.push(path);
    }
  }
  for (const edit of proposals) {
    try {
      checkedPath(project.root, edit.path);
      const before = selected.get(edit.path) ?? null;
      if (seen.has(edit.path)) {
        if (seen.get(edit.path)!==edit.content) blocked.push(edit.path);
        continue;
      }
      if (!selected.has(edit.path) && readSource(project.root, edit.path, true) !== null) {
        blocked.push(edit.path);
        continue;
      }
      seen.set(edit.path,edit.content);
      if (before !== edit.content) edits.push({id: randomUUID(), session: session.id, path: edit.path, before, after: edit.content, status: 'pending'});
    } catch { blocked.push(edit.path); }
  }
  if (hunks.size && (blocked.length || response.parsed.invalidBlocks)) edits.length=0;
  if (edits.length && response.parsed.calls.some(isVerificationCall))
    throw new Problem(502,'provider_format');
  const pluginBlocked = recordTurn(turn, response, edits, attempt, blocked.length);
  turn.signal.throwIfAborted();
  if (mode === 'build' && edits.length && currentRun(store,session.id,turn.step?.run)?.status!=='pausing' && settings.approval !== 'manual' && store.settings().approval !== 'manual') {
    try {
      if(blocked.length || response.parsed.invalidBlocks)throw new Problem(409,'changed');
      reviewEdits(store,project.root,session.id,{id:raw.id,action:'apply',edits:edits.map(edit=>edit.id)},true,true);
    } catch {
      blocked.push(...edits.map(edit=>edit.path));
    }
  }
  return { text: response.parsed.text, omitted: response.contextUsage.omittedMessages, blocked, pluginBlocked,
    protocolErrors: response.parsed.invalidBlocks, review: Boolean(response.parsed.tasks.length),
    native:Boolean(response.result.calls?.length),files:[...selected.keys()] };
}
