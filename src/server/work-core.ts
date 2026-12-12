import { randomUUID } from 'node:crypto';
import { Problem, nonempty, str } from '../shared/contracts.js';
import type { Edit } from '../shared/contracts.js';
import { list, preparePrompt, recordTurn, replay, respond, scheduledReply } from './assistant.js';
import type { Prompt, ScheduledRequest, Turn, TurnRequest } from './assistant.js';
import { checkedPath, readSource, scan } from './files.js';
import { reviewEdits } from './edits.js';
import { prepareAttempt, previousAttemptContext } from './tasks.js';
import { projectInstructions } from './project-instructions.js';

const directions = {
  plan: 'Inspect the supplied context and propose actionable tasks with concrete outcomes. Do not edit files. When submitting tasks for review, put a tasks array of short strings in one final fenced nuvora JSON object. The user decides whether to add them.',
  build: 'Propose edits in this project. Only change existing files included as workspace files in THIS request. If an existing file you need is missing, name it and ask the user to add it to context. You may propose new text files with relative paths. If edits are needed, put an edits array of {"path":"relative/path","content":"full new file including newlines"} in one final fenced nuvora JSON object. Give a short explanation and state what remains to be checked. Claim changes or verification only when supported by a recorded file outcome or tool receipt. If a current user-selected TODO is supplied, work on that item only. Use the latest workspace contents and recorded outcomes to continue outstanding work. The user confirms TODO completion.',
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
  const selected = new Map<string, string>();
  for (const file of files) selected.set(file, readSource(project.root, file)!);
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
  const {raw,project,store,session,settings,send}=turn;
  const mode=workMode(raw);
  if (replay(store, session, raw, ()=>{})) {
    await turn.plugins.runAutoAllowed(project, session.id, raw.id, turn.signal);
    turn.signal.throwIfAborted();
    send('done',{id:raw.id});
    return;
  }
  const {attempt,prepared}=prepareWork(turn,mode,false);
  const response=await respond(turn,prepared);
  const {selected}=response;
  const blocked: string[] = [], edits: Edit[] = [];
  const seen = new Map<string,string>();
  for (const edit of response.parsed.edits) {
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
  const pluginBlocked = recordTurn(turn, response, edits, attempt, blocked.length);
  turn.signal.throwIfAborted();
  if (mode === 'build' && edits.length && settings.approval !== 'manual' && store.settings().approval !== 'manual') {
    try {
      if(blocked.length || response.parsed.invalidBlocks)throw new Problem(409,'changed');
      reviewEdits(store,project.root,session.id,{id:raw.id,action:'apply',edits:edits.map(edit=>edit.id)},true);
    } catch {
      blocked.push(...edits.map(edit=>edit.path));
    }
  }
  // A command in the same reply starts from the saved project, including
  // any model edits the user authorized to be applied first.
  await turn.plugins.runAutoAllowed(project, session.id, raw.id, turn.signal);
  turn.signal.throwIfAborted();
  send('done', {id: raw.id, omitted: response.contextUsage.omittedMessages, blocked, pluginBlocked,
    protocolErrors: response.parsed.invalidBlocks});
}
