import { createReplyStream, type ReplyFailure } from './reply-stream.js';
import { selectedEffort } from '../shared/reasoning.js';
import { generationPetState } from '../web/companion.js';
import { batch, createSignal, onCleanup } from 'solid-js';
import { skillFitsMode, skillSelectionLimit } from '../shared/contracts.js';
import type { AgentInput,Core, Overview, SessionView } from '../shared/contracts.js';
import type { PluginCall } from '../shared/plugins.js';
import { outgoingAttachments, readAttachments } from '../web/attachments.js';
import type { DraftAttachment } from '../web/attachments.js';
import { err, lang, t } from '../web/i18n.js';
import type { UIProvider } from '../web/state.js';
import { workspaceRequest } from '../web/ui.js';
import { reviewIssueLabel } from '../web/file-review.js';

interface ConversationHost {
  core(): Core;
  view(): SessionView | undefined;
  overview(): Overview | undefined;
  activeProvider(): UIProvider | undefined;
  blocked(): boolean;
  refresh(session: string, signal?: AbortSignal): Promise<void>;
  openModels(): void;
  missingModel(): string;
  notify(message: string): void;
}

export function createConversation(host: ConversationHost) {
  const [draft, setDraft] = createSignal('');
  const [todoDraft, setTodoDraft] = createSignal('');
  const [queued,setQueued]=createSignal<AgentInput>();
  const [mode, setMode] = createSignal<'plan' | 'build'>('build');
  const [editSources,setEditSources]=createSignal(new Map<string,string>());
  const [files, setFiles] = createSignal<string[]>([]);
  const [skillIds, setSkills] = createSignal<string[]>([]);
  const [attachments, setAttachments] = createSignal<DraftAttachment[]>([]);
  const [importing, setImporting] = createSignal(false);
  const [taskId, setTaskId] = createSignal('');
  const [toolResultId, setToolResultId] = createSignal('');
  const [restrictedCommands, setRestrictedCommands] = createSignal(false);
  // An explicit selection restricts existing targets by default. This choice
  // is local to the active conversation and never follows a project switch.
  const [readScope,setReadScope]=createSignal<boolean>();
  const editFromReads=()=>readScope() ?? (files().length===0 && editSources().size===0);
  const live = createReplyStream();
  const [controller, setController] = createSignal<AbortController>();
  const [resumeRetry,setResumeRetry]=createSignal<string>();
  const [failure, setFailure] = createSignal<ReplyFailure>();
  let draftRevision = 0;
  let retry: {request: string; id: string; rejected?: boolean} | undefined;

  const busy = () => Boolean(controller());
  // A deletion can finish after its dialog has closed. Other conversations
  // remain usable, but a deleted conversation cannot accept a new draft.
  const [deletions,setDeletions] = createSignal<string[]>([]);
  const deleting = (id=host.view()?.session.id) => Boolean(id && deletions().includes(id));
  function beginDeletion(id:string) {
    setDeletions(ids=>[...ids,id]);
    return ()=>setDeletions(ids=>ids.filter(item=>item!==id));
  }
  const sendBlocked = () => host.blocked() || importing() || busy() || deleting();
  const promptMode = () => (host.core() === 'daily' ? 'chat' : mode());
  const task = () => host.view()?.tasks.find((item) => item.id === taskId() && !item.done);
  const usableResult = (call: PluginCall) => call.status === 'done' || (call.oneTimeOnly && call.status === 'failed');
  const toolResult = () => host.view()?.pluginCalls.find((call) =>
    call.id === toolResultId() && call.mode === promptMode() && usableResult(call));
  const availableSkills = () => host.overview()?.skills.filter(skill => skillFitsMode(skill, promptMode())) ?? [];
  const folderPicker = 'work-picker';
  let draftScope: string | undefined;
  // A full browser storage quota must not discard the current editor contents
  // or turn a successfully recorded reply into a failed submission.
  const unsavedText = new Map<string, string>();
  const draftKey = (scope: string) => 'nuvora.draft.' + scope;
  function readText(scope: string) {
    if (unsavedText.has(scope)) return unsavedText.get(scope)!;
    try { return sessionStorage.getItem(draftKey(scope)) || ''; }
    catch { return ''; }
  }
  function saveText(scope: string, text: string) {
    try {
      if (text) sessionStorage.setItem(draftKey(scope), text);
      else sessionStorage.removeItem(draftKey(scope));
      unsavedText.delete(scope);
    } catch {
      if (text && !unsavedText.has(scope)) host.notify(t('draftInMemory'));
      unsavedText.set(scope, text);
      // Don't bring back an obsolete draft if this page is refreshed.
      try { sessionStorage.removeItem(draftKey(scope)); } catch { /* unavailable */ }
    }
  }
  function editDraft(text: string) {
    draftRevision += 1;
    if (queued()?.text!==text.trim()) setQueued(undefined);
    setDraft(text);
    if (draftScope) saveText(draftScope, text);
  }
  const todoScope=(id:string)=>'todo.'+id;
  function editTodoDraft(text:string) {
    setTodoDraft(text);
    if (draftScope) saveText(todoScope(draftScope),text);
  }

  // Session IDs are unique across projects. Only text enters sessionStorage.
  // File handles, parsed attachments and other selections belong to this window.
  const captureContext = () => ({
    files:files(), sources:editSources(), skills:skillIds(),
    attachments:attachments(), task:taskId(), result:toolResultId(), queued:queued(), mode:mode(),
    failure:failure(), resume:resumeRetry(), retry,
  });
  const pendingContexts = new Map<string, ReturnType<typeof captureContext>>();
  function switchDraft(session?: string) {
    const previous = draftScope;
    if (session === previous) return;
    if (previous && (attachments().length || files().length || skillIds().length || taskId() ||
        toolResultId() || queued() || mode() === 'plan' || failure())) {
      pendingContexts.set(previous, captureContext());
    }
    // Only a direct move from Work's folder picker can carry a draft into a
    // project. Switching to Daily parks it until the picker is opened again.
    if (previous === folderPicker && session && host.core() === 'work' &&
        !pendingContexts.has(session) && !readText(session)) {
      const pending = pendingContexts.get(previous);
      if (pending) pendingContexts.set(session, pending);
      pendingContexts.delete(previous);
      saveText(previous, '');
      if (draft()) saveText(session, draft());
    }
    restoreDraft(session);
  }

  function restoreDraft(session?: string) {
    draftScope = session;
    const pending = session ? pendingContexts.get(session) : undefined;
    if (session) pendingContexts.delete(session);
    setQueued(pending?.queued);
    retry = pending?.retry;
    draftRevision += 1;
    batch(() => {
      setDraft(session ? readText(session) : '');
      setTodoDraft(session ? readText(todoScope(session)) : '');
      setMode(pending?.mode ?? 'build');
      setTaskId(pending?.task ?? '');
      setToolResultId(pending?.result ?? '');
      setFiles(pending?.files ?? []);
      setEditSources(pending?.sources ?? new Map());
      setAttachments(pending?.attachments ?? []);
      setSkills(pending?.skills ?? []);
      setRestrictedCommands(false);
      setReadScope(undefined);
      setFailure(pending?.failure);
      setResumeRetry(pending?.resume);
    });
  }

  function discardDraft(session: string) {
    pendingContexts.delete(session);
    saveText(session, '');
    saveText(todoScope(session),'');
    if (draftScope === session) restoreDraft(session);
  }

  // Confirmation can be dismissed while the server clears the old history.
  // Remove only the content present at confirmation, even after navigation.
  function prepareClear(session:string) {
    const previous=captureContext(), text=draft(), todo=todoDraft();
    return ()=>{
      if (readText(session)===text) saveText(session,'');
      if (readText(todoScope(session))===todo) saveText(todoScope(session),'');
      const context=draftScope===session?captureContext():pendingContexts.get(session);
      if (context) {
        pendingContexts.set(session,{
          attachments:context.attachments.filter(item=>!previous.attachments.includes(item)),
          files:context.files.filter(path=>!previous.files.includes(path)),
          skills:context.skills.filter(skill=>!previous.skills.includes(skill)),
          mode:context.mode===previous.mode?'build':context.mode,
          task:'',result:'',queued:undefined,sources:new Map(),
          failure:undefined,resume:undefined,retry:undefined,
        });
      }
      if (draftScope===session) restoreDraft(session);
    };
  }

  function taskAdded(session: string, text: string) {
    const scope=todoScope(session);
    if (readText(scope)===text) saveText(scope,'');
    if (draftScope===session && todoDraft()===text) setTodoDraft('');
  }

  function reconcile(overview: Overview) {
    const refresh = failure()?.refresh;
    if (refresh && host.view()?.messages.some(message => message.id === refresh)) setFailure(undefined);
    if (taskId() && !task()) setTaskId('');
    setSkills((ids) => ids.filter((id) => overview.skills.some((skill) => skill.id === id && skillFitsMode(skill, promptMode()))));
    if (toolResultId() && !toolResult()) setToolResultId('');
  }

  function addReadTarget(call:PluginCall) {
    const path=call.args.path;
    if (typeof path!=='string' || busy() || host.core()!=='work') return;
    if (!files().includes(path) && files().length>=12) return host.notify(t('limit')+' · 12');
    changeMode('build');
    if (!files().includes(path)) setFiles(items=>[...items,path]);
    setEditSources(items=>new Map(items).set(path,call.id));
  }

  function toggleContext(path: string) {
    if (!files().includes(path) && files().length >= 12) return host.notify(t('limit') + ' · 12');
    if (editSources().has(path)) {
      const next=new Map(editSources());
      next.delete(path);
      setEditSources(next);
    }
    setFiles((items) =>
      items.includes(path) ? items.filter((item) => item !== path) : [...items, path],
    );
  }

  function toggleSkill(id: string) {
    if (skillIds().includes(id)) setSkills((items) => items.filter((item) => item !== id));
    else {
      if (!availableSkills().some(skill => skill.id === id)) throw Error(err('skill_missing'));
      if (skillIds().length >= skillSelectionLimit) throw Error(t('limit') + ' · ' + skillSelectionLimit);
      setSkills((items) => [...items, id]);
    }
  }

  function changeMode(value: 'plan' | 'build') {
    if (value === 'plan') setTaskId('');
    setMode(value);
    const validSkills = new Set(availableSkills().map(skill => skill.id));
    setSkills((items) => items.filter(id => validSkills.has(id)));
    if (toolResultId() && !toolResult()) setToolResultId('');
  }

  function useTask(id: string) {
    if (!host.view()?.tasks.some((item) => item.id === id && !item.done)) throw Error(err('task_changed'));
    setTaskId(id);
    changeMode('build');
  }

  function continueTool(id: string) {
    if (busy()) return;
    const current = host.view();
    const call = current?.pluginCalls.find((call) => call.id === id && usableResult(call));
    if (!call) return;
    setTaskId('');
    const linkedTask = current?.taskRuns.find((run) => run.id === call.message && run.status === 'review')?.task;
    if (linkedTask && current?.tasks.some(item => item.id === linkedTask && !item.done)) useTask(linkedTask);
    else if (call.mode !== 'chat') changeMode(call.mode);
    setToolResultId(call.id);
    if (!draft().trim()) editDraft(t(call.status === 'failed' ? 'commandFixPrompt' :
      call.target?.startsWith('workspace:') ? 'explorationContinuePrompt' : 'pluginContinuePrompt'));
  }

  async function attachFiles(files: FileList | File[]) {
    if (importing() || deleting()) return false;
    const core = host.core(),
      session = host.view()?.session.id;
    setImporting(true);
    try {
      const added = await readAttachments(Array.from(files), attachments());
      if (host.core() !== core || host.view()?.session.id !== session) return false;
      setAttachments((items) => [...items, ...added]);
      return true;
    } catch (reason) {
      host.notify(reason instanceof Error ? reason.message : t('error'));
      return false;
    } finally {
      setImporting(false);
    }
  }

  function recoverAttachments() {
    const failed=failure();
    if(!failed?.attachments?.length||importing()||busy())return;
    const combined=[...attachments(),...failed.attachments];
    if(combined.length>6)return host.notify(t('limit')+' · 6');
    try {outgoingAttachments(combined,true);}
    catch(reason){host.notify(reason instanceof Error?reason.message:t('error'));return;}
    batch(()=>{
      setAttachments(combined);
      setFailure({...failed,attachments:undefined});
    });
  }

  function recoverSkills() {
    const failed=failure();
    if(!failed?.skills?.length||busy())return;
    const available=availableSkills();
    if(failed.skills.some(skill=>!available.some(current=>current.id===skill.id)))return host.notify(err('skill_missing'));
    const combined=[...new Set([...skillIds(),...failed.skills.map(skill=>skill.id)])];
    if(combined.length>skillSelectionLimit)return host.notify(t('limit')+' · '+skillSelectionLimit);
    batch(()=>{
      setSkills(combined);
      setFailure({...failed,skills:undefined});
    });
  }

  const taskForPrompt = () => (promptMode() === 'build' ? task()?.id : undefined);

  function payload() {
    const work = host.core() === 'work';
    const selectedTask = taskForPrompt();
    const selectedResult = toolResult();
    return {
      session: host.view()?.session.id,
      text: draft(),
      ...(work && queued()?.text===draft().trim() && host.view()?.control?.inputs.some(item=>item.id===queued()?.id)?{queuedInput:queued()!.id}:{}),
      mode: promptMode(),
      files: work ? files() : [],
      ...(work && promptMode()==='build' && editSources().size ? {editSources:[...editSources().values()]} : {}),
      ...(work && promptMode()==='build' ? {editFromReads:editFromReads()} : {}),
      attachments: outgoingAttachments(attachments()),
      skillIds: skillIds(),
      locale: lang(),
      ...(work && promptMode() === 'build' && restrictedCommands() ? { restrictedCommands: true } : {}),
      ...(selectedTask ? { taskId: selectedTask } : {}),
      ...(selectedResult ? { toolResultId: selectedResult.id } : {}),
    };
  }

  async function send(resumeMessage?:string) {
    if (sendBlocked()) return;
    const session = host.view()?.session.id;
    const submittedDraft = draft(), text = submittedDraft.trim();
    const agent=host.view()?.agent;
    const resume=resumeMessage && agent?.message===resumeMessage ? agent.resume : undefined;
    if (!session || (resumeMessage ? !resume?.ready : !text && !taskForPrompt())) return;
    setResumeRetry(resumeMessage);
    const provider = host.activeProvider();
    if (!provider || (!provider.model && !host.overview()?.runtimePlugins?.agentLoop)) {
      setFailure({ message: host.missingModel(), model: true, original:resume ? undefined : submittedDraft });
      host.notify(host.missingModel());
      host.openModels();
      return;
    }
    // A plan model is unusable until its account allows plan usage. Fail here
    // instead of starting a request that can only be rejected by the provider.
    if (provider.kind === 'chatgpt' && provider.hasKey === false) {
      const message = err('chatgptModelUnavailable');
      setFailure({ message, model: true, original:resume ? undefined : submittedDraft });
      host.openModels();
      return;
    }
    const abort = new AbortController();
    const submittedRevision = draftRevision;
    const submittedAttachments = resume ? [] : attachments();
    const submittedSkills = resume ? [] : skillIds().map(id=>({id,name:availableSkills().find(item=>item.id===id)?.name??id}));
    let complete = false;
    let rejectedBeforeStream = false;
    // A model may legitimately take minutes. Bound only the local snapshot
    // read after generation and let Stop interrupt it without resending.
    const refreshAfterReply = (ms:number) => {
      const deadline=AbortSignal.timeout(ms);
      return host.refresh(session,abort.signal.aborted ? deadline : AbortSignal.any([abort.signal,deadline]));
    };
    let id = '';
    const submittedMode = resume?.mode ?? promptMode();
    const acceptSubmission = () => {
      retry = undefined;
      if (resume) return;
      batch(() => {
        setTaskId('');
        setToolResultId('');
        setQueued(undefined);
      });
      if (draftRevision === submittedRevision) saveText(session, '');
    };
    try {
      const request = resume ? {session,resumeMessage,mode:resume.mode,
        ...(readScope()===false ? {editFromReads:false} : {}),
        ...(resume.mode==='build' && editSources().size ? {editSources:[...editSources().values()]} : {})} : {...payload(), text};
      const core = host.core();
      const fingerprint = JSON.stringify([core, request]);
      const prior = retry?.request === fingerprint ? retry : undefined;
      id = prior?.id ?? crypto.randomUUID();
      retry = {request:fingerprint, id};
      batch(() => {
        setFailure(undefined);
        setController(abort);
        live.reset({
          id, started: performance.now(), model: provider.model, mode: submittedMode,
          thinking: selectedEffort(provider) !== 'none',
          text: resume ? '' : text || task()?.text || '',
          parts: resume ? [] : [...attachments().map(part => part.name), ...files().map(path => 'workspace/' + path)],
        });
        // One-turn selections now belong to the serialized request. Changes
        // made while the reply streams belong to the next draft.
        if (!resume) {setDraft('');setAttachments([]);setSkills([]);}
      });
      generationPetState('thinking');
      const response = await workspaceRequest(
        'prompt',
        { ...request, id },
        core,
        abort.signal,
      );
      if (!response.ok) {
        // The local service starts a 200 stream before recording a turn.
        // Only a reused ID can refer to an earlier, uncertain submission.
        rejectedBeforeStream = !prior || prior.rejected===true;
        if (retry?.id===id) retry.rejected=rejectedBeforeStream;
        const data = await response.json();
        throw new Error(data.code ? err(data.code,data.detail) : response.statusText);
      }
      if (!response.body) throw new Error(err('provider_stream'));
      const result = await live.consume(response.body, id);
      complete = true;
      acceptSubmission();
      await refreshAfterReply(15_000);
      if (result.reason==='context' || result.reason==='editUnconfirmed' || result.reason==='editChanged') host.notify(t('run.'+result.reason));
      else if (result.reviewIssue) host.notify(reviewIssueLabel(result.reviewIssue));
      else if (result.blocked?.length) host.notify(t('patchBlocked') + ' ' + result.blocked.join(', '));
      else if (result.protocolErrors || result.pluginBlocked) host.notify(t('workProtocolBlocked'));
      else if (submittedMode === 'build') setEditSources(new Map());
      if (result.truncated) host.notify(t('replyTruncated'));
    } catch (reason) {
      if (host.view()?.session.id !== session) return;
      // Missing PDF pages and invalid local attachment selections fail before
      // a turn exists. Leave drafts, partial replies and history untouched.
      if (!id) {
        host.notify(reason instanceof Error ? reason.message : t('error'));
        return;
      }
      if (complete) {
        setFailure({refresh:id, committed:true, partial:live.text(), message:t('replyRefreshFailed')});
        return;
      }
      if (!rejectedBeforeStream) await refreshAfterReply(5_000).catch(() => {});
      if (host.view()?.session.id !== session) return;
      // An earlier step can already be in history when a later step fails.
      // Replaying that first request on retry would not resume the later step.
      const saved = Boolean(id && host.view()?.messages.some(message => message.id === id));
      const committed = saved || live.recorded() || live.previous().length > 0;
      if (committed) acceptSubmission();
      const unchanged = draftRevision===submittedRevision;
      const restore = !committed && !resume && unchanged && !attachments().length && !importing() && !skillIds().length;
      const validSkills=submittedSkills.filter(skill=>availableSkills().some(current=>current.id===skill.id));
      if(restore)batch(()=>{
        setDraft(submittedDraft);
        setAttachments(submittedAttachments);
        setSkills(validSkills.map(skill=>skill.id));
      });
      // Keep the old question in the failure card. It must not reappear
      // alongside new selections when this session is reopened.
      else if(!committed && !resume && unchanged)saveText(session,draft());
      const held = !committed && !restore && submittedAttachments.length ? submittedAttachments : undefined;
      const heldSkills = !committed && !restore && validSkills.length ? validSkills : undefined;
      const original = !committed && !resume ? submittedDraft : undefined;
      const stopped = abort.signal.aborted;
      const partial = !live.recorded() && (!saved || live.index() > 0) ? live.text().trimEnd() : '';
      if (stopped && !partial && !held && !heldSkills && (!original || draft() === original)) host.notify(t('replyStopped'));
      else setFailure({
        stopped, partial, original, committed, attachments:held, skills:heldSkills,
        message: stopped ? t('replyStopped') : reason instanceof TypeError ? t('replyDisconnected')
          : reason instanceof Error ? reason.message : t('error'),
      });
    } finally {
      if (id) generationPetState(complete ? 'done' : abort.signal.aborted ? 'idle' : 'error');
      batch(() => {
        setController(undefined);
        live.reset();
      });
    }
  }

  function stop() {
    const running = controller();
    if (!running || running.signal.aborted) return;
    live.stopping();
    running.abort();
  }
  function canRetry() {
    const failed = failure();
    if (!failed || sendBlocked()) return false;
    if (failed.refresh) return true;
    if (failed.committed||failed.attachments?.length||failed.skills?.length) return false;
    if (resumeRetry()) return host.view()?.agent?.message === resumeRetry() && Boolean(host.view()?.agent?.resume?.ready);
    return Boolean((draft().trim() || task()) && (failed.original === undefined || failed.original === draft()));
  }
  async function retryFailure() {
    if (!canRetry()) return;
    const session = host.view()?.session.id;
    const failed = failure();
    if (failed?.refresh && session) {
      try {
        await host.refresh(session);
        if (failure() === failed && host.view()?.session.id === session) setFailure(undefined);
      } catch { if (failure() === failed) host.notify(t('replyRefreshFailed')); }
    } else await send(resumeRetry());
  }
  onCleanup(stop);
  return {
    draft,
    todoDraft,
    setTodoDraft:editTodoDraft,
    taskAdded,
    mode,
    promptMode,
    files,
    skillIds,
    availableSkills,
    attachments,
    importing,
    taskId,
    task,
    toolResult,
    restrictedCommands,
    editFromReads,setReadScope,
    busy,
    sendBlocked,
    live,
    stream: live.text,
    streamUsage: live.usage,
    failure,
    dismissFailure: () => setFailure(undefined),
    canRetry,
    retry: retryFailure,
    recoverAttachments,
    recoverSkills,
    editDraft,
    useQueued: (item:AgentInput)=>{editDraft(item.text);setQueued(item);},
    session:host.view,
    reload:host.refresh,
    switchDraft,
    openFolderDraft: () => switchDraft(folderPicker),
    discardDraft,
    beginDeletion,
    deleting,
    prepareClear,
    reconcile,
    toggleContext,
    addReadTarget,
    editSources,
    toggleSkill,
    changeMode,
    useTask,
    clearTask: () => setTaskId(''),
    clearToolResult: () => setToolResultId(''),
    setRestrictedCommands,
    continueTool,
    attachFiles,
    removeAttachment: (index: number) => setAttachments((items) => items.filter((_, i) => i !== index)),
    refreshAttachments: () => setAttachments((items) => [...items]),
    payload,
    send,
    stop,
  };
}

export type Conversation = ReturnType<typeof createConversation>;
