import { Problem, nonempty, promptTextLimit, str } from '../shared/contracts.js';
import { list, preparePrompt, type TurnRequest } from './assistant.js';
import { isReadOnly } from './agent-controls.js';
import { batchProposal } from './patches.js';
import { assertReadGrant, readTargets } from './read-targets.js';
import { inspectionNote } from './language-navigation.js';
import { addReference } from './context-budget.js';
import { chosenRuntime } from './runtime-components.js';
import { digest, readSource, scan } from './files.js';
import { prepareAttempt, previousAttemptContext } from './tasks.js';
import { explorationInstructions } from './workspace-tools.js';
import { fileGuide, workspaceOutline } from './prompt-prefix.js';
import { projectInstructions } from './project-instructions.js';

const directions = {
  plan: 'Inspect requested project files with read-only tools before answering. Answer direct questions from evidence. Do not edit. When a plan is requested, propose actionable tasks with concrete outcomes in a tasks array of short strings in one final fenced nuvora JSON object. The user decides whether to add them.',
  build: 'Answer from evidence. Edit only on request. Existing targets must be attached. Prefer edit_file when available. Text fallback: one final fenced nuvora JSON object with patches (path, unique oldText, newText) or edits (path, full content) arrays. No overlapping changes. Stay on the selected TODO. User confirms completion.',
};
const fullIndexLimit=180;
export const workspacePersona='You are Narrow Signal Work, a locally hosted software development assistant.';

export function prepareWorkspace(turn: TurnRequest, mode: 'plan' | 'build', preview: boolean) {
  const {raw,project,store,session}=turn;
  if (raw.taskId!==undefined && raw.mode!=='build') throw new Problem(400,'task_build');
  const attempt = raw.taskId===undefined ? undefined : prepareAttempt(store,session.id,nonempty(raw.taskId,80));
  const notes = attempt ? str(raw.text??'',promptTextLimit).trim() : '';
  const request = {...turn,raw:{...raw,text:attempt ? notes||attempt.task.text : raw.text}};
  // A filename can start with whitespace. Trimming it would select a sibling
  // which the user never put in the edit context. readSource checks the path.
  const files = [...new Set(list(raw.files ?? [], 12).map(file => str(file,500)))].sort();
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
  const observed=mode==='build' && raw.editFromReads===true && !isReadOnly(store,session.id) ? readTargets(turn) : undefined;
  const rules = projectInstructions(project.root, [...files,...(observed?.keys()??[])]);
  const details = attempt ? [
    'Current user-selected TODO: '+JSON.stringify(attempt.task.text),
    previousAttemptContext(store,attempt.task,turn.step?.run,chosenRuntime(store,project.id,'session')?.component.historyTurns),
  ] : [];
  // Keep the built-in discovery shortcut separate from custom model,
  // replay and tool policies. The complete scan stays local.
  const outline=overview.files.length>fullIndexLimit && turn.provider.kind!=='opencode' &&
    (preview?!chosenRuntime(store,project.id,'agentLoop'):Boolean(turn.step?.prefix)) &&
    !chosenRuntime(store,project.id,'model') && !chosenRuntime(store,project.id,'tools') &&
    !chosenRuntime(store,project.id,'context') && !chosenRuntime(store,project.id,'sessionLog');
  const indexed=(outline?overview.files:overview.files.slice(0,fullIndexLimit)).map(file=>file.path);
  const prepare = (index:string,paths:string[]=[]) => preparePrompt(request, [
    workspacePersona,
    observed ? 'Implement requested changes in the project. For an existing file, use read-lines before edit_file unless attached. '+
      'Edit only exact text you have read. Use create_file only for new files. Do not just describe the fix. '+
      'Text fallback: final fenced nuvora JSON with patches (path, unique oldText, newText) or edits (path, full content). '+
      'Do not mix file edits with other tools. Stay on the selected TODO. User confirms completion.' : directions[mode],
    mode==='build' && turn.sandbox?.supported ?
      'After changes are applied run focused tests in the command sandbox. Mark verification commands with verify:true. Request tests separately from edits. Diagnose failures, repair, retest and report passed, failed and unrun checks.' : '',
    explorationInstructions(mode),
    ...(mode === 'build' ? [turn.settings.approval !== 'manual'
      ? 'Narrow Signal can apply valid project text edits automatically within the current write authorization.'
      : 'The user reviews proposed text edits before Narrow Signal writes them.'] : []),
    'Project ' + JSON.stringify(project.name) + '.',
    rules.base,
  ], preview, selected, {
    index,paths,outline,readTargets:observed,
    taskList: attempt ? undefined : 'Accepted task list:\n' + JSON.stringify(tasks),
    details,
    instructions: rules.nested,
  });
  const paths=(outline?workspaceOutline(indexed):indexed).map(file=>JSON.stringify(file));
  const indexTitle=outline ? 'Partial project outline (names only, use tools to find files):'
    : 'Current workspace file index (first '+fullIndexLimit+'):';
  const index=indexTitle+'\n'+paths.join('\n');
  let prepared=prepare(index,indexed);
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

// The optional clue has the same cost in preview and generation. It must
// never displace an attachment, named source, or earlier conversation.
export async function addWorkspaceGuide(turn:TurnRequest, prepared:ReturnType<typeof preparePrompt>, check:()=>void) {
  const {store,project,step,session}=turn;
  if ((step?.index ? !step.sourceGoal || prepared.recovered || !prepared.seed : !prepared.selected.size) ||
      prepared.userParts.length!==prepared.selected.size ||
      prepared.budget.blocker || prepared.budget.inputLimit-prepared.budget.estimatedInput<64 ||
      !prepared.native.some(t=>t.name==='edit_file') ||
      (['agentLoop','language','patch','tools'] as const).some(kind=>chosenRuntime(store,project.id,kind))) return;
  let note:string;
  if (prepared.selected.size!==1 || prepared.readTargets?.size) {
    for (const [path,target] of prepared.readTargets??[]) {
      if (!prepared.selected.has(path)) assertReadGrant(turn,target);
    }
    note=fileGuide(step?.sourceGoal??prepared.text,prepared.selected,prepared.readTargets,prepared.native.includes(batchProposal));
  } else {
    const [path,source]=[...prepared.selected][0];
    note=await inspectionNote(path,source,check,step?.sourceGoal??prepared.text);
    check();
    step?.assertCurrent?.();
    if (isReadOnly(store,session.id)) throw new Problem(409,'operation_permission_changed');
    if (readSource(project.root,path)!==source) throw new Problem(409,'file_changed',path);
  }
  const current=prepared.inputs.at(-1);
  // For read results the source is already in the preceding tool messages.
  // Keep the follow-up goal last, just as it is for a group of attachments.
  const before=step?.sourceGoal && !current?.parts.length && !current?.reference && !prepared.selected.size;
  if (addReference(prepared,note,before?'before':'after') && typeof prepared.system!=='string') {
    prepared.snapshot??={mode:'build',text:'',receiptIds:[]};
    if (before) prepared.snapshot.reference=note;
    else prepared.snapshot.text=[prepared.snapshot.text,note].filter(Boolean).join('\n\n');
  }
}
