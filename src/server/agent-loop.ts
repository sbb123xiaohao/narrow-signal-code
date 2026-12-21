import {beforeHook} from './agent-hooks.js';
import type { ToolPhase } from '../shared/reply-progress.js';
import {beginRun,controls,currentRun,isReadOnly,reviewedStep,runLimit,setRunStatus,steerInputs} from './agent-controls.js';
import { digest } from './files.js';
import { workCommands } from './work-commands.js';
import { agentView } from './agent-progress.js';
import { workspaceToolSource } from '../shared/plugins.js';
import { randomUUID } from 'node:crypto';
import { callsPerReplyLimit, Problem, promptTextLimit, str, type ReviewIssue } from '../shared/contracts.js';
import { batchProposal, valueHint, type PatchFailure } from './patches.js';
import { providerScope, replay, selectTurnTools, turnToolScope, type Turn } from './assistant.js';
import { describeTools } from './plugins.js';
import { importedPaths, mentionedPaths, type RunPrefix } from './prompt-prefix.js';
import { chosenRuntime, componentObject } from './runtime-components.js';
import { exampleChange } from './edit-feedback.js';
import { assertReadGrant } from './read-targets.js';
import { inspectionNote, supportsInspection } from './language-navigation.js';
import { requestedChecks } from './verification.js';
import { collectWrites, resumedWrites, unconfirmedWrites, writesStillCurrent } from './edit-evidence.js';

function correctionPrompt(failure:PatchFailure) {
  const intro='Nothing was executed. ';
  if (failure.options?.length===1) return intro+'The file has different line breaks. Preserve the original indentation and punctuation. '+
    'If the requested change matches, call edit_file with these exact arguments for just one line (quoted data): '+
    JSON.stringify({path:failure.path,...failure.options[0]});
  if (failure.options) return intro+'The previous oldText did not match exactly once. '+
    'Choose the one item in the quoted tool result options that matches the requested change. '+
    'Send one edit_file call on the same path. Copy its oldText and newText exactly, including line breaks. If unsure, report the conflict.';
  switch (failure.error) {
    case 'unchanged':
      return intro+'The edit produced no change after preserving line endings. Keep the original target text in oldText. In newText use the requested new value from the user or the recorded source. Submit one corrected edit_file only if a change is needed. Never claim the rejected edit was applied.';
    case 'read_required':
      return intro+'An edit needs a current read-lines result covering the exact target text. Search hits are insufficient. '+
        'Read the target with read-lines first and wait for the result. File (quoted data): '+JSON.stringify(failure.readPath);
    case 'read_before_edit':
      return intro+'Reads and edits must be separate. Request ONLY read-lines now. Wait for the content before editing. Read arguments (quoted data): '+JSON.stringify({path:failure.readPath});
    case 'edit_before_verify':
      if (failure.batch[0].name===batchProposal.name) return intro+'Submit ONLY one edit_files call with a fresh ID. Run the check separately after approval. Preserve this patch order (quoted data): '+JSON.stringify(failure.batch.map(item=>item.path));
      return intro+'Submit ONLY the file operations in the same order, with fresh call IDs. Run the check separately after the edits are applied. File operations (quoted data): '+JSON.stringify(failure.batch);
    case 'batch_conflict':
      return intro+'Retry the entire batch once with fresh call IDs. Repeat valid edits unchanged. Correct the reported errors, preserving syntax. Copy unique oldText from each file. '+
        (failure.batch[0].name===batchProposal.name?'Use one edit_files call with one patch per entry':'Submit exactly one edit_file call per entry')+
        ' in this order, including repeats (quoted data): '+JSON.stringify(failure.batch.map(item=>item.path))+'. Each newText must differ from oldText. If unsure, report the conflict.';
    case 'syntax_error':
      return intro+'The patch introduced a syntax error. Use the diagnostic and recorded source to correct the syntax with one minimal edit_file proposal. Preserve unrelated lines and delimiters.';
    case 'old_text_not_unique':
      return intro+'Multiple matches for oldText. Make exactly one edit_file proposal. Copy the original line containing the requested key, including all quotation marks, into oldText. Change just the requested value in newText. If still ambiguous, report the conflict.';
    case 'old_text_not_found':
      if (failure.hint) return intro+(failure.sourcePath?'Your oldText came from the source file. ':'The target has different formatting. ')+
        'The oldText below matches currentLines.text. The newText changes one value in place. Do not append anything. '+
        'If this is the requested change, send one edit_file call with these exact arguments. Otherwise report the conflict. Arguments (quoted data): '+
        JSON.stringify({path:failure.path,...failure.hint});
      if (failure.sourcePath) return intro+'Your oldText came from the source file. Submit one edit_file for the target. '+
        'For oldText copy the exact target fragment from currentLines.text. For newText change the requested value in place within that fragment. '+
        'Preserve the target syntax and spacing. Do not append the source line or create a second assignment. Use only the requested value from this source (quoted data): '+
        JSON.stringify({target:failure.path,source:failure.sourcePath,sourceLine:failure.sourceLine});
      return intro+'The proposed oldText was not found. Copy the exact original from currentLines.text or the attached file, including quotes, punctuation and whitespace. Request one corrected edit_file only if it matches uniquely, otherwise report the conflict.';
  }
}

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
  hasCalls: boolean;
  truncated?: boolean;
  files?:string[];
  patchFailure?:PatchFailure;
  reviewIssue?:ReviewIssue;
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
  const reportTool = (phase: ToolPhase) => send('activity', {phase});
  if (replay(store, session, raw, () => {})) {
    await plugins.runAutoAllowed(project, session.id, raw.id, signal, reportTool);
    signal.throwIfAborted();
    send('done', { id: raw.id });
    return;
  }
  const provider = chosenRuntime(store, project.id, 'agentLoop');
  const work=raw.mode!=='chat';
  const {resumed}=turn;
  const limit=work ? controls(store,session.id).limit.steps : 0;
  const configured = provider ? Math.min(limit||8,provider.component.maxSteps??4)
    : raw.mode==='chat' ? (raw.webSearch ? 2 : 1) : limit || (raw.mode==='build'?8:4);
  const maxSteps = resumed && !provider ? resumed.maxSteps : configured;
  const run=resumed?.run??raw.id;
  const start=resumed?.index??0;
  const {mode,locale,text,skillIds,pluginIds,workChecks,restrictedCommands,webSearch,taskId}=raw;
  const editFromReads=mode==='build' && raw.editFromReads===true && !isReadOnly(store,session.id);
  const prompt={mode,locale,text,skillIds,pluginIds,workChecks,restrictedCommands,webSearch,taskId,
    ...(typeof raw.editFromReads==='boolean'?{editFromReads}:{})};
  const scopeFor=(tools:ReturnType<typeof selectTurnTools>)=>digest(JSON.stringify([
    providerScope(turn),
    ...(['agentLoop','tools','sandbox','approval','patch','context','language','hooks'] as const).map(kind=>chosenRuntime(store,project.id,kind)?.revision),
    tools.map(({source,gateway,tool,mcp,search})=>[source.id,source.revision,tool.id,tool.openClaw && gateway?.revision,mcp?.revision,
      ...(search ? [search.service,search.revision] : [])]),
  ]));
  const scope=resumed?.scope??scopeFor(turnToolScope(turn));
  let prior=resumed?.previous;
  const editCallIds=resumed?.editCallIds??[];
  const assertCurrent=()=>{
    signal.throwIfAborted();
    const available=turnToolScope(turn);
    if (scope!==scopeFor(available) || (resumed && maxSteps!==resumed.maxSteps)) throw new Problem(409,'runtime_changed');
    if (prior) plugins.assertContinuation(project.id,session.id,prior);
    return available;
  };
  const evidence=(message:string,review=reviewedStep(store,message),recordedText?:string)=>{
    const receipts=review.hasCalls ? plugins.receipts(session.id,raw.mode,message).map(row=>row.receipt) : [];
    const edits=review.files.map(({path,status})=>({path,status}));
    const text=recordedText??store.db.prepare('SELECT text FROM messages WHERE id=? AND session=?').get(message,session.id)?.text;
    return {text,receipts,edits};
  };
  let state: unknown = resumed?.state ?? null;
  let previous=resumed ? evidence(resumed.previous) : null;
  let last: AgentStepResult | undefined;
  let files=raw.files??[];
  const goal=taskId ? String(store.db.prepare('SELECT text FROM tasks WHERE id=? AND session=?').get(taskId,session.id)?.text??'') : str(text??'',promptTextLimit);
  // Old checkpoints may predate steering metadata. Never reintroduce an
  // earlier goal after a correction, or bypass a custom history policy.
  const resumeFocus=resumed?.checkFromStep===0 && !provider && !chosenRuntime(store,project.id,'sessionLog') &&
    chosenRuntime(store,project.id,'session')?.component.historyTurns!==0;
  let focus=resumed ? '' : goal;
  let reason='complete';
  const prefix: RunPrefix | undefined = provider ? undefined : {};
  const writes=resumed && mode==='build' && !provider ? resumedWrites(store,session.id,run) : new Map<string,string|null>();
  let editReminder=resumed?.editReminder??false;
  let disputed:string[]=[];
  let sameResults=0,previousDigest='';
  let correctedRead=false, correctingRead=false, verificationReminder=resumed?.verificationReminder??false;
  let correctedPatch=false,requiredRead=false;
  let suggestedExample=false;
  let verify:{commands:string[];failed:boolean;missing:string[]}|undefined;
  // Include both the selected TODO and the user's accompanying instructions.
  // Only retain identifiers for matching receipts. These are never executed.
  const checksFor=(...instructions:string[])=>{
    if (provider || mode!=='build' || !restrictedCommands) return [];
    const keys=new Set(instructions.flatMap(value=>requestedChecks(value)));
    return keys.size<=3?[...keys]:[];
  };
  let requested=resumed ? resumed.requestedChecks??[] : checksFor(goal,...(taskId && typeof text==='string' && text!==goal ? [text] : []));
  let checkFromStep=resumed?.checkFromStep??0;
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
      if (correction) {
        focus='';
        verify=undefined;
        requested=checksFor(correction);
        // A new check needs a new receipt, even when the same command
        // passed earlier in the run. Keep old results visible in the UI.
        checkFromStep=index;
        verificationReminder=false;
        disputed=[];
        editReminder=false;
      }
      const repairing=prefix?.previous?.patchFailure && !steer.length && !readOnly ? prefix.previous.patchFailure : undefined;
      const repairingRead=correctingRead && !steer.length;
      correctingRead=false;
      const answerOnly=!provider && !repairing && !steer.length && index>0 && index+1===maxSteps;
      const tools=selectTurnTools(turn,assertCurrent());
      let action: AgentAction = { action: 'model' };
      const command=tools.some(({source})=>source.id===workCommands.manifest.id);
      const sources=new Map<string,string[]>();
      let sourceGoal:string|undefined;
      let rereadTarget=false;
      let searchedFile:string|undefined;
      let emptyFile=false;
      let uninspected:string[]|undefined;
      const mentions=prefix?.previous?.mentions;
      if (mode==='build' && (files.length || editFromReads) && !readOnly) for (const row of previous?.receipts??[]) {
        if (row.plugin!==workspaceToolSource || row.status!=='done' || row.toolExecutor || !('result' in row)) continue;
        const page=row.result as {request?:{path?:unknown;pattern?:unknown};version?:string;results?:{text:string}[]}|undefined;
        // A search confined to the already attached target cannot establish
        // the contents of another file mentioned by the user. Offer the name
        // only. A real read still requires a new, authorized tool request.
        if (index===1 && previous?.receipts.length===1 && !previous.edits.length && !steer.length) {
          const target=row.tool==='search-text'?page?.request?.pattern:row.tool==='read-lines'?page?.request?.path:undefined;
          if (mentions?.length && typeof target==='string' && files.includes(target)) uninspected=mentions;
          // A literal search may return nothing when the user describes a
          // symptom. Keep the named path in focus without treating a hit as
          // a read or expanding the user's edit selection.
          else if (row.tool==='search-text' && focus && focus.length<=1000) {
            if (!files.length && mentions?.length===1) searchedFile=mentions[0];
            else if (files.length===1 && !mentions?.length && mentionedPaths(files,focus,[]).length) rereadTarget=true;
          }
        }
        if (row.tool!=='read-lines') continue;
        const path=page?.request?.path;
        if (typeof path==='string' && files.includes(path)) rereadTarget=true;
        if (typeof path==='string' && !files.includes(path) && Array.isArray(page?.results)) {
          sources.set(path,page.results.map(item=>item.text));
          emptyFile=editFromReads && !page.results.length && page.version===digest('');
        }
      }
      const singleRead=previous?.receipts.length===1 ? sources.entries().next().value : undefined;
      // A model may paste a fix in the same reply that merely runs the
      // failing test. Catch that immediately, before a read/retest loop
      // spends the remaining steps. This is advice, never an operation.
      const failedCheck=previous?.receipts.length===1 && previous.receipts[0].status==='failed' &&
        previous.receipts[0].request?.verify && !previous.edits.length;
      const evidenceStep=prefix?.previous;
      const targets=evidenceStep?.workspace?.readTargets;
      // The picker and a successful read establish context, not an obligation
      // to change every file. Keep the original request and actual writes
      // together when the model decides whether it is time to verify.
      // An approved read must not replay the initial instruction as a new
      // action. Restore the goal only for reviewing actual saved changes.
      const reviewGoal=resumeFocus && !checkFromStep && writes.size ? goal : focus;
      const candidates=new Set(files);
      if (reviewGoal && editFromReads && evidenceStep?.workspace)
        for (const path of mentionedPaths(evidenceStep.workspace.paths,reviewGoal,[],12)) candidates.add(path);
      const remaining=[...candidates].filter(path=>!writes.has(path));
      const reviewFiles=writes.size && remaining.length && reviewGoal && reviewGoal.length<=2000 && !readOnly &&
        candidates.size>1 && (evidenceStep || resumeFocus) ?
        'The edit was applied. Do not repeat it. Review the actual changes against the original request (quoted data): '+
        JSON.stringify(reviewGoal)+'. File status (quoted data): '+JSON.stringify({applied:[...writes.keys()],unchanged:remaining})+
        '. Only edit another file if the request requires it. Leave references unchanged. If satisfied, finish without further edits.' : '';
      const example=command && focus && !readOnly && !answerOnly && !suggestedExample && evidenceStep &&
        (failedCheck || verify?.failed) && !chosenRuntime(store,project.id,'patch') ? evidenceStep : undefined;
      const hint=example && exampleChange(example.result.text,example.selected,targets);
      if (provider) {
        const plan = componentObject('agentLoop', provider.invoke({
          step: index, maxSteps, state, previous, mode, readOnly, editFromReads:editFromReads&&!readOnly,
          corrections:steer.map(row=>row.text), text: str(raw.text ?? '', promptTextLimit),
          plugins: pluginIds ?? [...new Set(tools.map(({source})=>source.id))], tools: describeTools(tools), model: turn.provider.model,
        }));
        const next = readAction(plan, index);
        if (!next) {
          if (previous) store.db.prepare('UPDATE agent_steps SET context=NULL WHERE run=?').run(run);
          break;
        }
        action = next;
        state = plan.state ?? null;
      } else if (repairing) {
        action={action:'model',instruction:correctionPrompt(repairing)};
      } else if (answerOnly) {
        action = { action: 'model', instruction: mode === 'chat'
          ? 'Answer the question using the recorded search results. Cite relevant sources. Do not request more tools.'
          : 'Finish now using recorded evidence. Do not request more tools. State any unresolved questions and report passed, failed and unrun checks.' };
      } else if (disputed.length) {
        action={action:'model',instruction:'Your report has no matching applied edit for these files (quoted data): '+JSON.stringify(disputed)+
          '. Reconcile the report with the original request and actual file reviews. Only submit changes if needed and authorized. '+
          'Keep reference files unchanged. Otherwise correct the report and state what remains undone. Do not repeat saved edits.'};
        disputed=[];
      } else if (hint) {
        const read=!evidenceStep?.selected.has(hint.path) && targets?.get(hint.path);
        if (read) assertReadGrant(turn,read);
        action={action:'model',instruction:'newText' in hint
          ? 'The check failed. The proposed code was shown in a reply but never applied. If this change matches the user request, call edit_file now with the exact arguments below. Run the failing check separately with verify:true after the edit. Arguments (quoted data): '+JSON.stringify(hint)
          : 'The test failed. The code you showed still has the same bug. Check whether the expression contains an extra increment or decrement. If a fix is requested, use edit_file now with this exact original line as oldText and correct the calculation in newText. Arguments (quoted data): '+JSON.stringify(hint)+'. Run the test separately after the edit.'};
        suggestedExample=true;
        verify=undefined;
      } else if (example && failedCheck && (files.length || editFromReads) && focus.length<=1000 &&
          /^```[\w.+-]*\s*$/m.test(example.result.text)) {
        // The example can be unchanged or incomplete, or intended for a
        // missing file. Do not turn it into a patch, even for a new file.
        const create=editFromReads && /\b(?:missing|new file|create)\b|缺少|缺失|新建|创建/i.test(focus);
        action={action:'model',instruction:'The test failed on the saved files. Your last reply showed code but did not write it. '+
          (create ? 'If the request is for a missing file, call create_file now with its path and complete content. ' :
            'If a fix was requested, find the smallest incorrect expression in the implementation and call edit_file with different oldText and newText. ')+
          'Keep tests unchanged. Rerun the check separately with verify:true after the edit. Original user goal: '+JSON.stringify(focus)};
        suggestedExample=true;
      } else if (verify) {
        action={action:'model',instruction:(verify.missing.length
          ? 'The following checks explicitly requested by the user are missing (quoted data, program and argument array): '+JSON.stringify(verify.missing)+'. Other commands cannot verify these checks. '
          : '')+(verify.commands.length
          ? 'The latest changes still lack passing verification. Prior checks (quoted data): '+JSON.stringify(verify.commands)+'. '
          : verify.missing.length ? ''
          : 'No verification has run on the changes. A claim in an answer is not a test result. ')+
          (verify.failed && (editFromReads || files.length)
            ? 'The check failed and no fix has been applied since. If a fix is requested, apply it with edit_file before retesting. Pasting code in an answer does not modify a file. Rerun with verify:true after fixing. '
            : 'If the task and permissions allow, run the requested or relevant check now with verify:true. ')+
          'Otherwise state why it remains unverified. Do not claim success.'};
        verify=undefined;
      } else if (repairingRead) {
        const failed=previous?.receipts.filter(row=>row.status==='failed')??[];
        action={action:'model',instruction:[
          previous?.receipts.some(row=>row.status==='done') && 'Keep the successful results. Only correct the failed inspections.',
          failed.some(row=>row.tool==='navigate-code') && 'Navigation failed at that line and column. Check the exact symbol via search-text or read-lines. Do not repeat the invalid position.',
          failed.some(row=>row.tool!=='navigate-code') && 'The recorded project read failed. Check the file index or use find-files to locate the correct path. Do not repeat the failed request or expand edit permissions. If unavailable, explain the block.',
        ].filter(Boolean).join(' ')};
      } else if (sameResults>=2) {
        action={action:'model',instruction:'The same result was returned repeatedly. Use the evidence to finish, or choose a different focused action. Do not repeat the same request.'};
      } else if (searchedFile) {
        action={action:'model',instruction:'Search results are not an editable source. If a change was requested, call read-lines on the named file now, then apply the smallest correction with edit_file. Path (quoted data): '+JSON.stringify(searchedFile)+'\nOriginal user goal: '+JSON.stringify(focus)};
      } else if (uninspected) {
        action={action:'model',instruction:uninspected.length===1
          ? 'The last operation inspected only an attached target. If the change depends on another file, use read-lines now. Omit start and end if you do not know the relevant line. Wait for the actual source value before editing. Read arguments (quoted data): '+JSON.stringify({path:uninspected[0]})
          : 'You reread an attached target. These other files named by the user are still unread: '+JSON.stringify(uninspected)+'. Use read-lines on needed sources before editing. Wait for the result.'+
            (focus && focus.length<=1000?'\nOriginal user goal: '+JSON.stringify(focus):'')};
      } else if (singleRead && emptyFile && !steer.length && !previous?.edits.length) {
        action={action:'model',instruction:'This file exists and is empty. If a change is requested, send a fenced nuvora JSON block with edits containing path and full content. Do not use create_file. Path (quoted data): '+JSON.stringify(singleRead[0])};
      } else if (singleRead && !steer.length && !previous?.edits.length &&
                 singleRead[1].every(line=>/^[\s\[\]{}(),;]*$/.test(line))) {
        action={action:'model',instruction:'The read returned only delimiters or no lines. If you need a value, inspect the relevant lines before editing. Do not guess. To read the first page use read-lines with only the path (quoted data): '+JSON.stringify({path:singleRead[0]})};
      } else if (editFromReads && sources.size && !previous?.edits.length && !steer.length) {
        const workspace=prefix?.previous?.workspace;
        const known=new Set([...files,...sources.keys(),...(workspace?.readTargets?.keys()??[])]);
        const observed=new Map(sources);
        for (const [path,target] of targets??[]) if (!sources.has(path)) {
          assertReadGrant(turn,target);
          observed.set(path,target.fragments.map(row=>row.text));
        }
        const imports=workspace && !chosenRuntime(store,project.id,'language')
          ? importedPaths(workspace.paths,observed,new Set([...known,...writes.keys()])) : [];
        const named=focus && workspace ? mentionedPaths(workspace.paths,focus,[]).filter(path=>!known.has(path) && !writes.has(path)) : [];
        const goalText=focus && focus.length<=1000 ? '\nOriginal user goal: '+JSON.stringify(focus) : '';
        let note='';
        const budget=evidenceStep?.budget;
        const room=budget && budget.inputLimit-budget.estimatedInput;
        const uniqueSource=singleRead && [...known].every(path=>path===singleRead[0] || !supportsInspection(path));
        if (uniqueSource && singleRead && !imports.length && !named.length && goalText && room && room>512 &&
            singleRead[1].every(s=>s.length<1024) && room>512+Math.ceil(Buffer.byteLength(JSON.stringify(previous?.receipts))/3) &&
            !chosenRuntime(store,project.id,'language') && !chosenRuntime(store,project.id,'patch') && !chosenRuntime(store,project.id,'tools')) {
          note=await inspectionNote(singleRead[0],singleRead[1].join('\n'),()=>signal.throwIfAborted(),focus);
          assertCurrent();
          if (isReadOnly(store,session.id)) throw new Problem(409,'operation_permission_changed');
        }
        if (!note && known.size>1 && !imports.length && !named.length && goalText) sourceGoal=focus;
        action={action:'model',instruction:(imports.length
          ? 'The code imports these possible implementations: '+JSON.stringify(imports)+'. Inspect the relevant implementation using read-lines. Do not change a test to make it pass.'
          : named.length ? 'These files were named by the user but are still unread: '+JSON.stringify(named)+'. Use read-lines on any needed sources before editing.'
          : note || 'If edits are requested, use edit_file to replace a unique fragment in the implementation, or create_file for a missing module. Keep tests and unrelated behavior intact. Think through the expected output on edge cases.')+goalText};
      } else if ((sources.size || rereadTarget) && !previous?.edits.length && !steer.length) {
        const paths=JSON.stringify({sources:[...sources.keys()],targets:files});
        // A requested reference read moves the original target far back
        // in the conversation. Refocus on the selected source, never the
        // reference, once the requested evidence has actually arrived.
        if (sources.size && files.length && focus && focus.length<=1000 &&
            mentionedPaths([...sources.keys()],focus,[]).length) sourceGoal=focus;
        action={action:'model',instruction:(files.length>1
          ? 'Use the recorded evidence. For each requested change, copy the exact oldText from the corresponding attached target. Keep reads and verification separate from edits.'
          : command
          ? 'Use the recorded evidence. If a change was requested, call edit_file with a short unique fragment from the attached target. Preserve unrelated code and tests.'
          : 'The attached file is the target. Keep the edit as small as possible. Replace just the incorrect expression in the original, using edit_file. Leave all unrelated lines and formatting untouched.')+
          ' Paths (quoted data): '+paths+(focus && focus.length<=1000?'\nOriginal user goal: '+JSON.stringify(focus):'')};
      } else if (mode==='build' && previous?.receipts.length && !previous.edits.length &&
                 previous.receipts.every(row=>row.request?.verify && row.status==='done')) {
        action={action:'model',instruction:reviewFiles
          ? reviewFiles+' Rerun checks after any further changes. Otherwise report the recorded results.'
          : 'The checks finished. Report the recorded results, including any limitations. If the requested work is complete, answer now without more calls.'};
      } else if (previous && mode==='build') {
        const failed=previous.receipts.some(row=>row.status==='failed');
        action={action:'model',instruction:failed && editFromReads
          ? 'Inspect the failure. For a code defect, use read-lines on the current implementation before editing again. Fix the cause, preserve the tests, then rerun the failed check with verify:true. If blocked, report why.'
          : failed
          ? 'Inspect the failed check. Repair the cause in the attached targets, then rerun the failed check after the edit is applied. Stop if blocked.'
          : previous.edits.length && reviewFiles ? reviewFiles+(command?' Run the requested checks with verify:true once all edits are applied.':'')
          : previous.edits.length ? 'The edit was applied. Do not repeat it. '+(command
            ? 'Run the requested or relevant check now with verify:true, then report the result. Rerun previously failed tests.'
            : (editFromReads || files.length) && focus && focus.length<=1000
            ? 'Review the actual change against the original request (quoted data): '+JSON.stringify(focus)+'. Check whether it fixes the example and preserves the required behavior. If it is wrong, read the current file before correcting it. Report the outcome and any tests not run.'
            : 'Report the outcome and mention any unrun tests. Only edit again if another requested change remains.')
          : 'Use recorded evidence. Report passed, failed and unrun checks when finished.'};
      }
      // Host follow-up directions belong to this step. Changing the system
      // message here invalidates the entire cached conversation on each call.
      const direction = !provider && action.action==='model' ? action.instruction : undefined;
      if (direction) action={action:'model'};
      const request = index===0 ? raw : {
        ...raw, id: index===start ? raw.id : randomUUID(), attachments: [], toolResultId: undefined,files,
        editSources: index===start ? raw.editSources : undefined,
        text: 'Continue the current request using recorded results.'+
          (direction?'\n'+direction:'')+
          (correction?'\nNew user instructions (take priority): '+correction:'')+
          (previous?.edits.length ? '\nFile review outcomes (quoted data): '+JSON.stringify(previous.edits) : ''),
      };
      const step:NonNullable<Turn['step']> = { run,index,action,assertCurrent,readOnly,steer,prefix,answerOnly,sourceGoal,investigation: !provider && index>0,
        canCorrectPatch:!provider && !correctedPatch && !readOnly && index+1<maxSteps,
        directResults:!provider && !answerOnly && !steer.length && !sources.size && !rereadTarget && !searchedFile && !uninspected && sameResults<2 && !previous?.edits.length &&
          Boolean(previous?.receipts.length && previous.receipts.every(r=>r.plugin===workspaceToolSource &&
            r.status==='done' && !r.toolExecutor && r.tool!=='read-result')),
        receiptIds:previous?.receipts.map(row=>row.id)??[],
        checkpoint:{prompt,scope,state,maxSteps,editCallIds,requestedChecks:requested,checkFromStep,verificationReminder,editReminder} };
      const model=prefix?.window ? {...turn.provider,context:prefix.window} : turn.provider;
      const result = await execute({ ...turn, provider:model, tools, raw: request, step });
      if (!result) { reason='context'; break; }
      last = result;
      let progress=work ? currentRun(store,session.id,run) : undefined;
      if (progress?.status==='pausing') {reason='paused';break;}
      if (step.refusedAction) {reason='stepBudget';break;}
      if (last.hasCalls) {
        await plugins.runAutoAllowed(project, session.id, request.id, signal, reportTool);
        if (work) progress=currentRun(store,session.id,run);
      }
      signal.throwIfAborted();
      if (progress?.status==='pausing') {reason='paused';break;}
      const correctionAllowed=last.patchFailure && step.canCorrectPatch &&
        prefix?.previous?.message===request.id && !last.pluginBlocked && !last.protocolErrors;
      if (correctionAllowed && prefix?.previous) {
        const anchor=prefix.previous.result.calls?.[0]?.args.oldText;
        if (last.patchFailure?.error==='old_text_not_found' && typeof anchor==='string' && anchor.trim()) {
          const origins=[...sources].filter(([,lines])=>lines.some(line=>line===anchor));
          if (origins.length===1) {
            last.patchFailure.sourcePath=origins[0][0];
            if (Buffer.byteLength(anchor)<=320) last.patchFailure.sourceLine=anchor;
            // A model may have copied the source line into oldText and
            // the target value into newText. Both must be evidenced. Do
            // not reinterpret arbitrary edits or expand the selection.
            const proposed=prefix.previous.result.calls?.[0]?.args.newText;
            const target=prefix.previous.selected.get(last.patchFailure.path);
            last.patchFailure.hint=target && typeof proposed==='string' && singleRead && files.length===1 &&
              mentions?.includes(singleRead[0]) ? valueHint(target,proposed,anchor,singleRead[1]) : undefined;
          }
        }
        prefix.previous.patchFailure=last.patchFailure;
        // Asking for missing evidence does not consume the one repair of
        // an actual patch. A second pre-read rejection uses that last chance.
        if (last.patchFailure?.error==='read_required' && !requiredRead) requiredRead=true;
        else correctedPatch=true;
      } else if (last.blocked?.length || last.pluginBlocked || last.protocolErrors) {reason=readOnly?'readOnly':'blocked';break;}
      const review=reviewedStep(store,request.id,!provider && mode==='build' && !correctedRead && index+1<maxSteps);
      if (review.stopped) {reason='blocked';break;}
      if (review.correctable) correctingRead=correctedRead=true;
      const budget=progress && runLimit(progress);
      if (budget) {reason=budget;break;}
      if (last.review || !review.ready) {reason='review';break;}
      const recorded=evidence(request.id,review,last.text);
      collectWrites(writes,review.files);
      if (!provider && mode==='build' && !step.redirected && !recorded.edits.length && !recorded.receipts.length &&
          !last.patchFailure && !steerInputs(store,session.id,run).length) {
        const known=new Set([...candidates,...(targets?.keys()??[]),...(prefix?.previous?.mentions??[])]);
        disputed=unconfirmedWrites(last.text,known,writes);
        if (disputed.length) {
          if (editReminder || readOnly || index+2>=maxSteps) {reason='editUnconfirmed';break;}
          editReminder=true;
        }
      }
      if ((repairing || repairingRead) && !step.redirected && !recorded.edits.length && !recorded.receipts.length) {reason='blocked';break;}
      // An unrelated successful command is not a reason to spend the next
      // model call on a premature summary. Ask for the missing check now,
      // while there is still an action step left.
      const checkedOnly=requested.length && !verificationReminder && recorded.receipts.length &&
        recorded.receipts.every(r=>r.request?.verify && r.status==='done');
      if (!provider && mode==='build' && !disputed.length && command && !readOnly && !step.redirected && !last.patchFailure && !recorded.edits.length &&
          (!recorded.receipts.length || checkedOnly) && (!steer.length || requested.length) && !steerInputs(store,session.id,run).length) {
        const state=agentView(store,session.id,checkFromStep);
        if (state && (requested.length || state.changed || state.checks.some(c=>c.status==='failed'))) {
          // The most recent execution of each command determines whether it
          // verified the current file versions. A prior failure stays visible.
          const latest=new Map(state.checks.map(c=>[c.command,c]));
          const outstanding=[...latest.values()].filter(c=>c.outdated || c.status==='failed');
          const missing=requested.filter(key=>!latest.has(key));
          if (missing.length || (!checkedOnly && (outstanding.length || !latest.size))) {
            if (verificationReminder) {reason=outstanding.length?'blocked':'unverified';break;}
            if (index+2>=maxSteps) {reason='stepBudget';break;}
            verificationReminder=true;
            verify={missing,commands:outstanding.slice(-3).map(c=>c.command.slice(0,512)),
              failed:outstanding.some(c=>c.status==='failed' && !c.outdated)};
          } else if (!checkedOnly && [...latest.values()].some(c=>c.status!=='passed')) {
            reason='unverified';
            break;
          }
        }
      }
      if (index+1===maxSteps) {reason=step.redirected || review.files.length || recorded.receipts.length ? 'stepBudget' : 'complete';break;}
      prior=request.id;
      previous=recorded;
      files=result.files??files;
      if (provider || step.redirected || verify || disputed.length || (work && steerInputs(store,session.id,run).length)) continue;
      const {receipts,edits}=previous;
      // Repeated identical evidence is a stalled investigation. Leave the
      // checkpoint available for an explicit continuation, not another charge.
      if (!edits.length && receipts.length && !steer.length) {
        const signature=digest(JSON.stringify(receipts.map(({id,...receipt})=>receipt)));
        sameResults=signature===previousDigest?sameResults+1:1;
        previousDigest=signature;
        if (sameResults>=4) {reason='stalled';break;}
      } else {sameResults=0;previousDigest='';}
      const searched=receipts.some(row=>row.status==='done' && tools.some(item=>
        item.search && item.source.id===row.plugin && item.tool.id===row.tool));
      if (searched) continue;
      const explored=receipts.some(row=>tools.some(({source,tool})=>
        tool.files==='workspace' && source.id===row.plugin && tool.id===row.tool));
      // A fenced command can be unmarked. Just like a native command, it
      // must not end a run that still needs proof of the requested checks.
      const checked=receipts.some(row=>row.request?.verify ||
        (command && requested.length && row.plugin===workCommands.manifest.id));
      const partial=reviewGoal && candidates.size>1 && [...candidates].some(path=>!writes.has(path));
      if (!explored && !result.native && !checked && !((command || partial) && edits.length && !receipts.length)) break;
    }
    if (reason==='complete' && mode==='build' && !provider && !writesStillCurrent(project.root,writes))
      reason='editChanged';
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
  send('done', { id: raw.id, ...(work || reason==='context'?{reason}:{}), omitted: last?.omitted, blocked: last?.blocked,
    pluginBlocked: last?.pluginBlocked, protocolErrors: last?.protocolErrors, truncated: last?.truncated, reviewIssue:last?.reviewIssue });
}
