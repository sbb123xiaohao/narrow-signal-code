import { generationPetState } from '../web/companion.js';
import { batch, createSignal, onCleanup } from 'solid-js';
import { skillFitsMode, skillSelectionLimit } from '../shared/contracts.js';
import type { AgentInput,Core, Overview, SessionView, TokenUsage } from '../shared/contracts.js';
import { pluginSelectionLimit } from '../shared/plugins.js';
import type { PluginCall } from '../shared/plugins.js';
import { outgoingAttachments, readAttachments } from '../web/attachments.js';
import type { DraftAttachment } from '../web/attachments.js';
import { err, lang, t } from '../web/i18n.js';
import type { UIProvider } from '../web/state.js';
import { workspaceRequest } from '../web/ui.js';

interface ConversationHost {
  core(): Core;
  view(): SessionView | undefined;
  overview(): Overview | undefined;
  activeProvider(): UIProvider | undefined;
  blocked(): boolean;
  reload(session: string): Promise<void>;
  scrollToEnd(): void;
  openModels(): void;
  missingModel(): string;
  notify(message: string): void;
}

export function createConversation(host: ConversationHost) {
  const [draft, setDraft] = createSignal('');
  const [queued,setQueued]=createSignal<AgentInput>();
  const [mode, setMode] = createSignal<'plan' | 'build'>('build');
  const [editSources,setEditSources]=createSignal(new Map<string,string>());
  const [files, setFiles] = createSignal<string[]>([]);
  const [skillIds, setSkills] = createSignal<string[]>([]);
  const [pluginIds, setPlugins] = createSignal<string[]>([]);
  const [attachments, setAttachments] = createSignal<DraftAttachment[]>([]);
  const [importing, setImporting] = createSignal(false);
  const [taskId, setTaskId] = createSignal('');
  const [toolResultId, setToolResultId] = createSignal('');
  const [workChecks, setWorkChecks] = createSignal(false);
  const [webSearch, setWebSearch] = createSignal(false);
  const [restrictedCommands, setRestrictedCommands] = createSignal(false);
  const [stream, setStream] = createSignal('');
  const [streamUsage, setStreamUsage] = createSignal<TokenUsage>();
  const [controller, setController] = createSignal<AbortController>();
  const [resumeRetry,setResumeRetry]=createSignal<string>();
  const [failure, setFailure] = createSignal<{ message: string; model?: boolean }>();
  let draftRevision = 0;
  let retry: {request: string; id: string} | undefined;

  const busy = () => Boolean(controller());
  const promptMode = () => (host.core() === 'daily' ? 'chat' : mode());
  const task = () => host.view()?.tasks.find((item) => item.id === taskId() && !item.done);
  const usableResult = (call: PluginCall) => call.status === 'done' || (call.oneTimeOnly && call.status === 'failed');
  const toolResult = () => host.view()?.pluginCalls.find((call) =>
    call.id === toolResultId() && call.mode === promptMode() && usableResult(call));
  const availableSkills = () => host.overview()?.skills.filter(skill => skillFitsMode(skill, promptMode())) ?? [];
  const activePlugin = (id: string) =>
    host
      .overview()
      ?.plugins.find(
        (plugin) =>
          plugin.manifest.id === id &&
          plugin.enabled &&
          plugin.manifest.tools.length > 0 &&
          plugin.manifest.modes.includes(promptMode()),
      );

  function editDraft(text: string) {
    const session = host.view()?.session.id;
    draftRevision += 1;
    if (queued()?.text!==text.trim()) setQueued(undefined);
    setDraft(text);
    if (!session) return;
    const key = 'nuvora.draft.' + session;
    if (text) sessionStorage.setItem(key, text);
    else sessionStorage.removeItem(key);
  }

  function restoreDraft(session?: string) {
    setQueued(undefined);
    draftRevision += 1;
    batch(() => {
      setDraft(session ? sessionStorage.getItem('nuvora.draft.' + session) || '' : '');
      setTaskId('');
      setToolResultId('');
      setFiles([]);
      setEditSources(new Map());
      setAttachments([]);
      setSkills([]);
      setPlugins([]);
      setWebSearch(false);
      setRestrictedCommands(false);
      setFailure(undefined);
      setResumeRetry(undefined);
    });
  }

  function resetCore() {
    restoreDraft();
    setWorkChecks(false);
  }

  function reconcile(overview: Overview) {
    if (taskId() && !task()) setTaskId('');
    setSkills((ids) => ids.filter((id) => overview.skills.some((skill) => skill.id === id && skillFitsMode(skill, promptMode()))));
    if (toolResultId() && !toolResult()) setToolResultId('');
    setPlugins((ids) => ids.filter(activePlugin));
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
    if (editSources().has(path)) {
      const next=new Map(editSources());
      next.delete(path);
      setEditSources(next);
    }
    setFiles((items) =>
      items.includes(path) ? items.filter((item) => item !== path) : items.length < 12 ? [...items, path] : items,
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

  function togglePlugin(id: string) {
    if (pluginIds().includes(id)) setPlugins((items) => items.filter((item) => item !== id));
    else {
      if (!activePlugin(id)) throw Error(err('plugin_changed'));
      if (pluginIds().length >= pluginSelectionLimit) throw Error(err('plugin_limit'));
      setPlugins((items) => [...items, id]);
    }
  }

  function changeMode(value: 'plan' | 'build') {
    if (value === 'plan') setTaskId('');
    setMode(value);
    const validSkills = new Set(availableSkills().map(skill => skill.id));
    setSkills((items) => items.filter(id => validSkills.has(id)));
    setPlugins((items) => items.filter(activePlugin));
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
    if (host.core() === 'work' && call.plugin === 'nuvora-project-checks') setWorkChecks(true);
    if (activePlugin(call.plugin) && !pluginIds().includes(call.plugin) && pluginIds().length < pluginSelectionLimit)
      setPlugins(ids => [...ids, call.plugin]);
    setToolResultId(call.id);
    if (!draft().trim()) editDraft(t(call.status === 'failed' ? 'commandFixPrompt' :
      call.target?.startsWith('workspace:') ? 'explorationContinuePrompt' : 'pluginContinuePrompt'));
  }

  async function attachFiles(files: FileList | File[]) {
    if (importing() || busy()) return false;
    const core = host.core(),
      session = host.view()?.session.id;
    setImporting(true);
    try {
      const added = await readAttachments(Array.from(files), attachments());
      if (host.core() !== core || host.view()?.session.id !== session || busy()) return false;
      setAttachments((items) => [...items, ...added]);
      return true;
    } catch (reason) {
      host.notify(reason instanceof Error ? reason.message : t('error'));
      return false;
    } finally {
      setImporting(false);
    }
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
      attachments: outgoingAttachments(attachments()),
      skillIds: skillIds(),
      pluginIds: pluginIds().filter(activePlugin),
      locale: lang(),
      ...(work && workChecks() ? { workChecks: true } : {}),
      ...(webSearch() ? { webSearch: true } : {}),
      ...(work && promptMode() === 'build' && restrictedCommands() ? { restrictedCommands: true } : {}),
      ...(selectedTask ? { taskId: selectedTask } : {}),
      ...(selectedResult ? { toolResultId: selectedResult.id } : {}),
    };
  }

  async function send(resumeMessage?:string) {
    if (host.blocked() || importing() || busy()) return;
    const session = host.view()?.session.id;
    const submittedDraft = draft(), text = submittedDraft.trim();
    const agent=host.view()?.agent;
    const resume=resumeMessage && agent?.message===resumeMessage ? agent.resume : undefined;
    if (!session || (resumeMessage ? !resume?.ready : !text && !taskForPrompt())) return;
    setResumeRetry(resumeMessage);
    const provider = host.activeProvider();
    if (!provider || (!provider.model && !host.overview()?.runtimePlugins?.agentLoop)) {
      setFailure({ message: host.missingModel(), model: true });
      host.notify(host.missingModel());
      host.openModels();
      return;
    }
    // A plan model is unusable until its account allows plan usage. Fail here
    // instead of starting a request that can only be rejected by the provider.
    if (provider.kind === 'chatgpt' && provider.hasKey === false) {
      const message = err('chatgptModelUnavailable');
      setFailure({ message, model: true });
      host.openModels();
      return;
    }
    setFailure(undefined);

    const abort = new AbortController();
    const submittedRevision = draftRevision;
    let complete = false;
    try {
      const request = resume ? {session,resumeMessage,mode:resume.mode,
        ...(resume.mode==='build' && editSources().size ? {editSources:[...editSources().values()]} : {})} : {...payload(), text};
      const core = host.core();
      const fingerprint = JSON.stringify([core, request]);
      const id = retry?.request === fingerprint ? retry.id : crypto.randomUUID();
      retry = {request:fingerprint, id};
      batch(() => {
        setController(abort);
        setStream('');
        setStreamUsage(undefined);
        if (!resume) setDraft('');
      });
      generationPetState('thinking');
      host.scrollToEnd();
      const response = await workspaceRequest(
        'prompt',
        { ...request, id },
        core,
        abort.signal,
      );
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.code ? err(data.code,data.detail) : response.statusText);
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error('The model stream is unavailable.');
      const decoder = new TextDecoder();
      let buffer = '', hasBlockedWork = false, blockedPaths:string[]=[];
      const frame = (line: string) => {
        if (!line.trim()) return;
        const value = JSON.parse(line);
        if (value.event === 'step') {
          setStream('');
          setStreamUsage(undefined);
        }
        if (value.event === 'delta') setStream((text) => text + (value.data.text || ''));
        if (value.event === 'usage') setStreamUsage(value.data);
        if (value.event === 'done') {
          complete = true;
          blockedPaths=value.data.blocked??[];
          hasBlockedWork = Boolean(value.data.protocolErrors || value.data.pluginBlocked || value.data.blocked?.length);
        }
        if (value.event === 'error') throw new Error(err(value.data.code || 'provider_stream',value.data.detail));
      };
      try {
        while (true) {
          const chunk = await reader.read();
          buffer += decoder.decode(chunk.value, { stream: !chunk.done });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) frame(line);
          if (chunk.done) {
            frame(buffer);
            break;
          }
        }
      } finally {
        reader.releaseLock();
      }
      if (!complete) throw new Error(err('provider_stream'));
      retry = undefined;
      if (!resume) batch(() => {
        setTaskId('');
        setToolResultId('');
        setAttachments([]);
        setSkills([]);
        setPlugins([]);
        setWebSearch(false);
      });
      if (!resume && draftRevision === submittedRevision) sessionStorage.removeItem('nuvora.draft.' + session);
      await host.reload(session);
      if (blockedPaths.length) host.notify(t('patchBlocked')+' '+blockedPaths.join(', '));
      else if (hasBlockedWork) host.notify(t('workProtocolBlocked'));
      else if (promptMode()==='build') setEditSources(new Map());
    } catch (reason) {
      if (!complete && host.view()?.session.id===session) await host.reload(session).catch(()=>{});
      if (!complete && !resume && draftRevision === submittedRevision && host.view()?.session.id === session) setDraft(submittedDraft);
      if (!abort.signal.aborted) setFailure({ message: reason instanceof Error ? reason.message : t('error') });
    } finally {
      generationPetState(complete ? 'done' : abort.signal.aborted ? 'idle' : 'error');
      setController(undefined);
      setStream('');
    }
  }

  const stop = () => controller()?.abort();
  onCleanup(stop);
  return {
    draft,
    mode,
    promptMode,
    files,
    skillIds,
    availableSkills,
    pluginIds,
    attachments,
    importing,
    taskId,
    task,
    toolResult,
    workChecks,
    webSearch,
    restrictedCommands,
    busy,
    stream,
    streamUsage,
    failure,
    dismissFailure: () => setFailure(undefined),
    canRetry: () => resumeRetry() ? host.view()?.agent?.message===resumeRetry() && Boolean(host.view()?.agent?.resume?.ready)
      : Boolean(draft().trim() || task()),
    retry: () => { if (!busy()) void send(resumeRetry()); },
    editDraft,
    useQueued: (item:AgentInput)=>{editDraft(item.text);setQueued(item);},
    session:host.view,
    reload:host.reload,
    restoreDraft,
    resetCore,
    reconcile,
    toggleContext,
    addReadTarget,
    editSources,
    toggleSkill,
    togglePlugin,
    changeMode,
    useTask,
    clearTask: () => setTaskId(''),
    clearToolResult: () => setToolResultId(''),
    setWorkChecks,
    setWebSearch,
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
