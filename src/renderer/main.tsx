import { rememberPosition, tabPosition, viewPreferences } from '../web/view-preferences.js';
import '../../static/desktop-pet/avatar.css';
import { pluginLabels } from '../shared/plugin-labels.js';
import { For, Show, batch, createSignal, createEffect, createMemo, onCleanup, onMount } from 'solid-js';
import { GitPanel } from './git-panel.js';
import { render } from 'solid-js/web';
import {
  ChevronRight, Ellipsis, FileCode2, FolderOpen, ListTodo, MessageSquarePlus,
  MessagesSquare, PanelLeft, Pin,
  Plus, Puzzle, Search, Settings2, ShieldCheck, X,
  Command, BookOpen, Archive, BarChart3, Bell, Bot, Boxes, Clock, Gauge, GitBranch, Keyboard,
  Palette, Pencil, TextCursorInput, ArrowLeftRight,
} from 'lucide-solid';
import type { Core, HistoryMatch, Overview, Project, Provider, Session, SessionView, WorkspaceSnapshot } from '../shared/contracts.js';
import { clipText, promptTextLimit } from '../shared/contracts.js';
import { providesAppearance, type PluginCall } from '../shared/plugins.js';
import type { ApprovalMode } from '../shared/permissions.js';
import { coreFromLocation } from '../shared/core-routing.js';
import { applyAppearanceProfile, applyTheme, motionAllowed, paintBg, petSource, pref, readPluginMedia, restoreAppearance, setPref, withPetSource } from '../web/appearance.js';
import { connectPet, syncDesktopCompanion } from '../web/companion.js';
import { readDesktopPetVisibility, updateDesktopPetVisibility } from '../web/personalization.js';
import { err, lang, setLang, t } from '../web/i18n.js';
import { api, projectId, setCore as setRequestCore, setProject } from '../web/ui.js';
import type { WorkspaceBoot } from '../web/state.js';
import type { ShortcutId } from '../shared/shortcuts.js';
import { activeDialog } from '../web/modal-focus.js';
import { formatShortcut } from './shortcut-labels.js';
import { shortcutPreferences } from './shortcut-preferences.js';
import { shortcutKeyHandler, watchShortcutComposition } from './shortcut-input.js';
import { initialGreeting, presentLaunch } from '../web/intro.js';
import { fileReviewGroups } from '../web/file-review.js';
import { taskList } from '../web/tasks.js';
import { installFeatures } from './feature-runtime.js';
import { localeText } from './workbench-text.js';
import { createConversation } from './conversation.js';
import { ConversationMessages } from './conversation-messages.js';
import { pluginViews, PluginScreen } from './plugin-views.js';
import { Composer } from './composer.js';
import { CommandPalette, type CommandItem } from './command-palette.js';
import { SessionActions } from './session-actions.js';
import { createHistorySearch, HistorySearchPanel } from './history-search.js';
import { FileTree } from './file-tree.js';
import { SourcePreview } from './source-preview.js';
import type { SourceLocation } from '../shared/source-preview.js';
import { Presence } from './presence.js';
import { ResizeHandle } from './resize.js';
import { UsageSummary } from './usage-summary.js';
import type { ModelKeyOptions } from '../web/model-drafts.js';
import { Welcome } from './welcome.js';
import './theme.css';
import './features.css';
import './preferences.css';
import './motion.css';
import './workbench.css';
import './composer-model.css';
import './agent.css';
import '../../static/select-menu.css';

type SidePanel = 'files' | 'context' | 'history' | 'skills' | 'plugins' | 'review' | null;

import { ComponentWidget, ComponentWidgets, componentStyle, resolveComponents, selectedAppearance } from './component-widgets.js';
import type { ComponentName } from '../shared/component-customization.js';
import { Titlebar } from './titlebar.js';
import { authorize, permitted, resetTitlebar } from './titlebar-extensions.js';

function Main() {
  const initialCore: Core = coreFromLocation(location.pathname, location.search);
  const welcomeStatus = viewPreferences.getItem('nuvora.welcome');
  const firstRun = welcomeStatus === 'pending' || (!welcomeStatus &&
    !viewPreferences.getItem('nuvora.lastProject') && !viewPreferences.getItem('nuvora.locale'));
  const [welcomeOpen, setWelcomeOpen] = createSignal(false);
  const [core, setCore] = createSignal<Core>(initialCore);
  const [boot, setBoot] = createSignal<WorkspaceBoot>();
  const [overview, setOverview] = createSignal<Overview>();
  const screens = createMemo(() => pluginViews(overview()));
  const [pageKey, setPageKey] = createSignal('');
  const [hiddenView, setHiddenView] = createSignal('');
  const components = createMemo(() => resolveComponents(overview()));
  const component = (name: ComponentName) => componentStyle(components(), name);
  // Store.sessions applies the selected provider after the main and pinned groups.
  const sessions = () => boot()?.sessions ?? [];
  const titlebarScope=()=>JSON.stringify([core(),boot()?.project?.id??'']);
  const [welcomeKey, setWelcomeKey] = createSignal(initialGreeting());
  const [view, setView] = createSignal<SessionView>();
  type Choice = 'model' | 'approval';
  type PendingChoices = Partial<Record<Choice, Promise<WorkspaceBoot['settings']>>>;
  const [pendingChoices, setPendingChoices] = createSignal<Partial<Record<Core, PendingChoices>>>({});
  const updatingModel = () => Boolean(pendingChoices()[core()]?.model);
  const updatingApproval = () => Boolean(pendingChoices()[core()]?.approval);
  const [creatingSession, setCreatingSession] = createSignal(false);
  const [toolRun, setToolRun] = createSignal<string>();
  const [newMessages, setNewMessages] = createSignal<string[]>([]);
  const [openingProject, setOpeningProject] = createSignal(false);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const [shownNotice, setShownNotice] = createSignal('');
  createEffect(() => { const value = notice(); if (value) setShownNotice(value); });
  const [panel, setOverlayPanel] = createSignal<SidePanel>(null);
  const [todoOpen, setTodoOpen] = createSignal(false);
  const todoAvailable = () => core() === 'work' && Boolean(view()) && !loading() && !error();
  let todoToggle: HTMLButtonElement | undefined;
  let todoHeading: HTMLHeadingElement | undefined;
  function showTodo(visible: boolean) {
    if (!todoAvailable()) return;
    if (visible) setOverlayPanel(null);
    setTodoOpen(visible);
    if (visible) todoHeading?.focus();
    if (!visible) todoToggle?.focus();
  }
  function setPanel(value: SidePanel) {
    if (value && !view()) return;
    if (value) {
      setTodoOpen(false);
      setMobileNav(false);
    }
    setOverlayPanel(value);
  }
  const [shownPanel, setShownPanel] = createSignal<SidePanel>(null);
  createEffect(() => { const value = panel(); if (value) setShownPanel(value); });
  const [palette, setPalette] = createSignal(false);
  const [fileQuery, setFileQuery] = createSignal('');
  const [selectedFile, setSelectedFile] = createSignal<SourceLocation>();
  const narrow = matchMedia('(max-width: 780px)');
  const [narrowLayout, setNarrowLayout] = createSignal(narrow.matches);
  const [mobileNav, setMobileNav] = createSignal(false);
  const [sidebarHidden, setSidebarHidden] = createSignal(false);
  let navigationToggle: HTMLButtonElement | undefined;
  let navigationClose: HTMLButtonElement | undefined;
  let workspaceTools: HTMLDivElement | undefined;
  const [colorTheme, setColorTheme] = createSignal(pref('theme'));
  const [locale, setLocaleState] = createSignal(lang());
  const [appearanceRevision, setAppearanceRevision] = createSignal(0);
  const [companionRequested, setCompanionRequested] = createSignal(false);
  const historySearch = createHistorySearch(() => view()?.session.id);
  const [sidebarOverride, setSidebarWidth] = createSignal(Number(viewPreferences.getItem('nuvora.sidebarWidth')) || 0);
  const themeWidth = (name: string, fallback: number) => {
    appearanceRevision();
    return Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || fallback;
  };
  const sidebarWidth = () => Math.min(360, Math.max(200, sidebarOverride() || themeWidth('--sidebar-width', 248)));
  const [inspectorOverride, setInspectorWidth] = createSignal(Number(viewPreferences.getItem('nuvora.inspectorWidth')) || 0);
  const inspectorWidth = () => Math.min(720, Math.max(300, inspectorOverride() || themeWidth('--inspector-width', 380)));
  let features: ReturnType<typeof installFeatures> | undefined;
  let epoch = 0;
  let workspaceLoad: AbortController | undefined;
  let noticeTimer: number | undefined;
  const say = (key: string) => localeText[locale()]?.[key] ?? localeText.en[key] ?? key;
  const tr = (key: string, fallback: string) => { locale(); const value = t(key); return value === key ? fallback : value; };
  const activeProvider = () => boot()?.settings.providers.find(item => item.id === boot()?.settings.active);
  const savedModels = () => boot()?.settings.providers.filter(item => item.model) ?? [];
  const sessionTitle = (session: Session) => session.title || (core() === 'daily' && session.main
    ? tr('main', '主对话') : core() === 'work' && session.main
    ? tr('projectSession', '项目会话') : tr('untitled', say('new')));
  const commandLabel = () => core() === 'daily' ? tr('dailyCommandSearch', '搜索对话、模型和操作') : say('command');
  const currentTitle = () => view() ? sessionTitle(view()!.session) : say('new');
  const turns = createConversation({
    core, view, overview, activeProvider, blocked: () => loading() || openingProject() || creatingSession() ||
      updatingModel() || updatingApproval() || Boolean(toolRun()??backgroundId()),
    refresh: (session,signal) => loadWorkspace(session,core(),true,undefined,signal),
    openModels: () => openPreferences('models-add'), missingModel: () => say('noModel'), notify,
  });
  const {
    importing, mode, files: contextFiles, streamUsage, skillIds: selectedSkills,
    toggleContext, todoDraft, setTodoDraft,
  } = turns;
  const busy = () => turns.busy() || Boolean(toolRun());
  const pluginScreen = createMemo(() => {
    const conversation = view();
    if (!conversation) return;
    const { main, pages } = screens();
    const page = pages.find(item => item.key === pageKey());
    if (page && !busy()) return page;
    if (turns.failure() || conversation.taskRuns.some(run => run.status === 'review') ||
        conversation.pluginCalls.some(call => call.status === 'pending') ||
        conversation.plans.some(plan => plan.status === 'pending') || conversation.edits.some(edit => edit.status === 'pending')) return;
    return main?.key === hiddenView() ? undefined : main;
  });
  const pluginWorkspace = () => !loading() && !error() && pluginScreen()?.view.surface === 'workspace';
  function openPluginPage(key: string) {
    workspaceTools?.hidePopover();
    setPalette(false);
    setPanel(null);
    setTodoOpen(false);
    setMobileNav(false);
    setPageKey(key);
    if (!key) setHiddenView('');
  }
  function showBuiltinConversation() {
    setPageKey('');
    setHiddenView(screens().main?.key ?? '');
  }
  async function sendPrompt() {
    setPageKey('');
    if (core() === 'work' && !boot()?.project) await chooseProject();
    if (core() === 'work' && !boot()?.project) return;
    await turns.send();
  }

  function toggleSkill(id: string) {
    try { turns.toggleSkill(id); }
    catch (reason) { notify(reason instanceof Error ? reason.message : tr('error', '操作失败')); }
  }
  const navigationBlocked = () => busy() || importing() || openingProject() || creatingSession();
  createEffect(() => {
    if (!companionRequested() || !boot() || loading()) return;
    setCompanionRequested(false);
    runFeature('companion-chat');
  });
  const pendingEdits = () => view()?.edits.filter(edit => edit.status === 'pending') ?? [];
  const editNeedsAttention = () => Boolean(pendingEdits().length || boot()?.editRecovery?.length);
  const editPanelTitle = () => editNeedsAttention() ? tr('review', '审核改动') : t('edit');
  const tasks = () => view()?.tasks ?? [];
  const completedTasks = () => tasks().filter(task => task.done).length;
  function foregroundSession() {
    const selectedCore = core(), project = projectId, session = view()?.session.id;
    return () => core() === selectedCore && projectId === project && view()?.session.id === session;
  }
  function showSession(next: SessionView) {
    const previous = view();
    if (previous?.session.id === next.session.id && previous.messages.length > next.messages.length) {
      historySearch.clearResults();
    }
    if (next.messages.length || (previous && previous.session.id !== next.session.id)) setWelcomeKey('');
    const added = previous?.session.id === next.session.id
      ? next.messages.slice(-2).filter(message => !previous.messages.some(item => item.id === message.id))
      : [];
    setNewMessages(added.map(message => message.id));
    setView(next);
  }

  function selectWorkspaceProject(id: string) {
    if (id === projectId) return;
    if (boot()) setWelcomeKey('');
    if (view()) turns.switchDraft();
    setProject(id);
    batch(() => {
      historySearch.reset();
      setFileQuery('');
      setOverview(undefined);
      setView(undefined);
      setTodoOpen(false);
      setPanel(null);
    });
    applyAppearanceProfile();
  }

  async function loadWorkspace(sessionId = '', selectedCore = core(), preserveConversation = false,
    historyTarget?: Pick<HistoryMatch,'session'|'message'>, replySignal?: AbortSignal) {
    const ticket = ++epoch;
    workspaceLoad?.abort();
    features?.cancelHistory();
    const controller = new AbortController();
    workspaceLoad = controller;
    const { signal } = controller;
    const current = () => ticket === epoch && !signal.aborted;
    const lastProjectKey = 'nuvora.lastProject.' + selectedCore;
    const rememberedSession = (project: string) => tabPosition('nuvora.session.' + project)
      || viewPreferences.getItem('nuvora.session.' + project) || '';
    // The reply is already on screen. Do not replace the entire workbench
    // (and the focused composer) with a loading screen to commit it.
    const inPlace = preserveConversation && sessionId === view()?.session.id && selectedCore === core();
    if (!inPlace) setLoading(true);
    setError('');
    try {
      const pending = pendingChoices()[selectedCore];
      if (pending?.model || pending?.approval) {
        await Promise.allSettled([pending.model, pending.approval]);
        if (!current()) return;
      }
      const tabProject=tabPosition(lastProjectKey);
      const previousProject = projectId || tabProject || viewPreferences.getItem(lastProjectKey) || '';
      const preferred = sessionId || rememberedSession(previousProject);
      const pet = petSource();
      const query = new URLSearchParams();
      if (preferred) query.set('session', preferred);
      if (!projectId && selectedCore==='work' && tabProject) query.set('resumeProject',tabProject);
      if (pet) query.set('pet', pet);
      const route = query.size ? 'workspace?' + query : 'workspace';
      const snapshotSignal = replySignal ? AbortSignal.any([signal,replySignal]) : signal;
      const { boot: workspace, view: firstView, overview: projectOverview } =
        await api<WorkspaceSnapshot>(route, undefined, selectedCore, snapshotSignal);
      if (!current()) return;
      const project = workspace.project?.id ?? '';
      const remembered = sessionId || rememberedSession(project);
      // Older installations only record a session under its project ID.
      const conversation = project && remembered && firstView?.session.id !== remembered &&
        workspace.sessions.some(item => item.id === remembered)
        ? await api<SessionView>('session?id=' + encodeURIComponent(remembered), undefined, selectedCore, snapshotSignal, project)
        : firstView;
      if (!current()) return;
      // Normal startup may fall back to the first session. A link to a
      // specific history result must not open an unrelated conversation.
      if (historyTarget && (conversation?.session.id !== historyTarget.session ||
          (historyTarget.message && !conversation.messages.some(item=>item.id===historyTarget.message)))) {
        notify(t('historyMissing'));
        return;
      }
      const profile = selectedAppearance(projectOverview);
      const pluginMedia = profile?.customization ? await readPluginMedia({core:selectedCore, project, id:profile.id}) : undefined;
      if (!current()) return;
      replySignal?.throwIfAborted();
      shortcutPreferences.initialize(workspace.desktopShortcuts);
      batch(() => {
        selectWorkspaceProject(project);
        setBoot(workspace);
        setOverview(projectOverview);
        if (!conversation || !projectOverview) {
          setView(undefined);
          setPanel(null);
          if (workspace.core === 'work' && !workspace.project) turns.openFolderDraft();
          else turns.switchDraft();
          setSelectedFile(undefined);
          return;
        }
        const session = conversation.session.id;
        const sessionChanged = view()?.session.id !== session;
        if (sessionChanged) turns.switchDraft(session);
        showSession(conversation);
        if (sessionChanged) {
          setPageKey('');
          setHiddenView('');
          setSelectedFile(undefined);
        }
        rememberPosition('nuvora.session.' + project, session);
        rememberPosition(lastProjectKey, project);
        viewPreferences.setItem('nuvora.lastProject', project);
        turns.reconcile(projectOverview);
      });
      const appearance = withPetSource(profile?.customization, workspace.pets);
      if(historyTarget){
        setPanel(null);
        showBuiltinConversation();
      }
      applyAppearanceProfile(profile?.theme, appearance, pluginMedia, resolveComponents(projectOverview));
      setAppearanceRevision(value => value + 1);
      void syncDesktopCompanion().catch(() => {});
      const sandbox = workspace.restrictedCommands;
      if (workspace.project && (sandbox?.platform === 'windows' || sandbox?.platform === 'macos')) {
        void api<NonNullable<WorkspaceBoot['restrictedCommands']>>('sandbox/status', undefined, selectedCore, signal, project).then(result => {
          if (current()) setBoot(boot => boot &&
            boot.settings.sandboxMode === workspace.settings.sandboxMode &&
            boot.settings.wslDistro === workspace.settings.wslDistro
            ? { ...boot, restrictedCommands: result } : boot);
        }).catch(() => {});
      }
      if (project) requestAnimationFrame(() => {
        if (!current()) return;
        paintBg();
        if(historyTarget?.message){
          const message = document.getElementById('message-' + historyTarget.message);
          message?.scrollIntoView({ behavior: motionAllowed() ? 'smooth' : 'auto', block: 'center' });
          message?.focus({ preventScroll: true });
        }
      });
    } catch (reason) {
      if (current() && historyTarget) {
        notify(reason instanceof Error ? reason.message : say('failed'));
        return;
      }
      if (current() && inPlace) throw reason;
      if (current()) setError(reason instanceof Error ? reason.message : say('failed'));
    } finally {
      if (current()) setLoading(false);
    }
  }

  async function selectSession(id: string) {
    if (!id || (id === view()?.session.id && !loading() && !error()) || navigationBlocked()) return;
    await loadWorkspace(id);
    setMobileNav(false);
  }

  async function createSession(message?: string) {
    const session = view()?.session;
    if (!session || navigationBlocked() || loading()) return;
    const current = foregroundSession();
    setCreatingSession(true);
    try {
      const created = message
        ? await api<{ id: string }>('session/fork', {
          session: session.id, message, title: clipText(t('forkTitle') + ' · ' + sessionTitle(session),120),
        })
        : await api<{ id: string }>('session/new', { title: '' });
      if (!current()) return;
      await loadWorkspace(created.id);
      if (view()?.session.id === created.id) setPanel(null);
    } catch (reason) {
      if (current()) notify(reason instanceof Error ? reason.message : say('failed'));
    } finally {
      setCreatingSession(false);
    }
  }

  async function newSession() {
    if (navigationBlocked()) return;
    if (!boot()?.project) { await chooseProject(); return; }
    await createSession();
  }

  async function changeProject(event: Event) {
    const select = event.currentTarget as HTMLSelectElement;
    const root = select.value;
    // Keep the picker in sync with the active folder until opening succeeds.
    select.value = boot()?.project?.root || '';
    if (!root || root === select.value) return;
    await openProject(root);
  }

  async function openProject(root?: string, pick = false) {
    if (core() !== 'work' || navigationBlocked()) return;
    setOpeningProject(true);
    try {
      const result = await api<{ project: Project | null }>('project', pick ? { pick: true } : { root }, 'work');
      if (!result.project) return;
      selectWorkspaceProject(result.project.id);
      await loadWorkspace();
      setMobileNav(false);
    } catch (reason) {
      notify(reason instanceof Error ? reason.message : err('project_missing'));
    } finally { setOpeningProject(false); }
  }

  async function chooseProject() {
    if (boot()?.nativePicker) { await openProject(undefined, true); return; }
    setMobileNav(false);
    runFeature('open');
  }

  async function changeCore(next: Core) {
    if (core() === next || navigationBlocked()) return;
    const url = new URL(location.href);
    url.pathname = next === 'daily' ? '/daily' : '/work';
    url.searchParams.delete('core');
    history.replaceState(null, '', url);
    (document.getElementById('modal') as HTMLDialogElement)?.close();
    batch(() => {
      setLoading(true);
      selectWorkspaceProject('');
      setRequestCore(next);
      setCore(next);
      setMobileNav(false);
      setBoot(undefined);
      setOverview(undefined);
      setView(undefined);
      setPanel(null);
      setPalette(false);
      setNotice('');
      turns.switchDraft();
      setSelectedFile(undefined);
      setFileQuery('');
      historySearch.reset();
    });
    await loadWorkspace('', next);
  }

  async function saveChoice(kind: Choice, patch: ({active: string; provider?: Provider} & ModelKeyOptions) | {approval: ApprovalMode}) {
    const target = core();
    if (loading() || pendingChoices()[target]?.[kind]) return false;
    const track = (save?: Promise<WorkspaceBoot['settings']>) => setPendingChoices(all => ({
      ...all, [target]: { ...all[target], [kind]: save },
    }));
    const save = api<WorkspaceBoot['settings']>('settings', patch, target);
    track(save);
    try {
      const settings = await save;
      // The server returns the whole snapshot. Independent saves can finish
      // out of order, so only apply the fields this choice actually changed.
      const fields = kind === 'model' ? {active: settings.active, providers: settings.providers}
        : {approval: settings.approval};
      setBoot(previous => previous?.core === target
        ? { ...previous, settings: { ...previous.settings, ...fields } } : previous);
      return core() === target;
    } catch (reason) {
      if (core() === target) notify(reason instanceof Error ? reason.message : say('failed'));
      return false;
    } finally {
      track();
    }
  }

  async function saveModel(active: string, provider?: Provider, keys?: ModelKeyOptions) {
    if (!active || loading() || updatingModel()) return false;
    if (!provider && active === boot()?.settings.active) return true;
    return saveChoice('model', {active, provider, ...keys});
  }
  const changeModel = (active: string) => saveModel(active);

  async function saveApproval(approval: ApprovalMode) {
    if (approval === boot()?.settings.approval) return true;
    return saveChoice('approval', {approval});
  }

  function openSource(location:SourceLocation) {
    if(core()!=='work'||!projectId||loading())return;
    setSelectedFile({...location});
    setPanel('files');
  }

  async function openHistoryMatch(match: Pick<HistoryMatch,'session'|'message'>) {
    if (navigationBlocked()) return;
    await loadWorkspace(match.session,core(),false,match);
  }

  async function decidePlan(id: string, accept: boolean) {
    if (!view() || loading() || busy()) return;
    const session = view()!.session.id;
    const current = foregroundSession();
    try {
      await api('plan', { session, id, accept });
      if (current() && !loading()) await loadWorkspace(session, core(), true);
    } catch (reason) { if (current()) notify(reason instanceof Error ? reason.message : 'Unable to review plan.'); }
  }

  async function togglePlugin(id: string, action: 'enable' | 'disable') {
    const plugin = overview()?.plugins.find(item => item.manifest.id === id);
    if (!plugin) return;
    const current = foregroundSession();
    try {
      await api('plugin', { action, id, revision: plugin.revision });
      if (current()) await loadWorkspace(view()?.session.id);
    } catch (reason) { if (current()) notify(reason instanceof Error ? reason.message : 'Unable to update plugin.'); }
  }

  async function activatePluginTheme(id: string) {
    const plugin = overview()?.plugins.find(item => item.manifest.id === id);
    const current = foregroundSession();
    try {
      await api('plugin', { action: 'theme', id, revision: plugin?.revision || '' });
      if (current()) await loadWorkspace(view()?.session.id);
    } catch (reason) { if (current()) notify(reason instanceof Error ? reason.message : 'Unable to apply plugin theme.'); }
  }


  async function decidePluginCall(call: PluginCall, action: 'approve' | 'reject' | 'once' | 'session' | 'always' | 'deny' | 'background', resume=false) {
    const session = view()?.session.id;
    if (!session || busy() || loading()) return;
    setToolRun(call.id);
    const current=foregroundSession();
    try {
      await api('plugin/call', { session, id:call.id, ...(action==='background'?{action:'once',background:true}:{action}) });
      if (current() && !loading()) await loadWorkspace(session, core(), true);
    }
    catch (reason) { notify(reason instanceof Error ? reason.message : 'Unable to review tool request.'); return; }
    finally { setToolRun(undefined); }
    if (resume && current() && !loading()) await turns.send(call.message);
  }

  const backgroundId = createMemo(() => view()?.jobs?.find(job=>job.finished===null)?.id);
  const currentSessionId = createMemo(() => view()?.session.id);
  createEffect(()=>{
    const id=backgroundId(),session=currentSessionId(),target=core();
    if (!id || !session || loading()) return;
    const controller=new AbortController();
    let timer:number|undefined, failures=0;
    onCleanup(()=>{
      controller.abort();
      window.clearTimeout(timer);
    });
    // The command runs independently of the status connection. Reconnect
    // only to the read-only wait endpoint, never to the command itself.
    const check = async () => {
      try {
        const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
        const jobs=await api<NonNullable<SessionView['jobs']>>('command/jobs',{session,wait:id},target,signal);
        if (controller.signal.aborted) return;
        if (!jobs.some(job=>job.id===id && job.finished===null)) {
          await loadWorkspace(session,target,true);
        }
        failures=0;
      } catch {
        if (controller.signal.aborted) return;
        if (!failures) notify(t('jobReconnecting'));
        failures=Math.min(failures+1,5);
      }
      if (!controller.signal.aborted) timer=window.setTimeout(check,250 * 2 ** failures);
    };
    void check();
  });

  async function stopPluginCall(id: string) {
    const session = view()?.session.id;
    if (!session || (toolRun() !== id && backgroundId()!==id)) return;
    try { await api('plugin/call/stop', { session, id }); }
    catch (reason) { notify(reason instanceof Error ? reason.message : 'Unable to stop tool.'); }
  }

  function openPreferences(section = 'general') { if (boot()) runFeature('pref-tab', section); }
  function openReview() { setPanel('review'); }
  function taskMarkup() {
    const session = view();
    locale();
    return session ? taskList(session, busy(), turns.taskId()) : '';
  }
  function runFeature(action: string, value = '') { void features?.run(action, value); }
  async function runSessionAction(session: Session, action: string) {
    if (navigationBlocked() || loading()) return;
    if (view()?.session.id !== session.id) await selectSession(session.id);
    if (view()?.session.id !== session.id || navigationBlocked()) return;
    setMobileNav(false);
    runFeature(action);
  }

  function changeTheme(value: string) {
    setPref('theme', value);
    setColorTheme(value);
  }

  async function finishWelcome(space?: Core, configureModel?: boolean) {
    viewPreferences.setItem('nuvora.welcome', 'done');
    setWelcomeOpen(false);
    if (space) await changeCore(space);
    if (configureModel) openPreferences('models');
  }

  function changeLocale(value: string) {
    setLang(value);
    setLocaleState(value);
    document.documentElement.lang = value;
  }

  function openPalette() { setPalette(true); }

  function openTool(value: SidePanel) {
    workspaceTools?.hidePopover();
    setPanel(value);
  }

  function openExtension(value: 'skills' | 'plugins') {
    if (view()) openTool(value);
    else {
      workspaceTools?.hidePopover();
      openPreferences(value);
    }
  }

  // The new layout can be clickable before the browser delivers the media query change.
  function syncNavigationLayout() {
    setNarrowLayout(narrow.matches);
    if (!narrow.matches) setMobileNav(false);
  }

  function toggleSidebar() {
    syncNavigationLayout();
    setSidebarHidden(value => !value);
  }

  function openNavigation() {
    syncNavigationLayout();
    setMobileNav(true);
    requestAnimationFrame(() => { if (mobileNav()) navigationClose?.focus(); });
  }

  function closeNavigation() {
    setMobileNav(false);
    navigationToggle?.focus();
  }

  function notify(message: string) {
    setNotice(message);
    window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => setNotice(''), 4600);
  }

  function openHistorySearch() {
    if (!view()) return;
    historySearch.editQuery('');
    setPanel('history');
    setMobileNav(false);
    requestAnimationFrame(() => {
      if (panel() === 'history' && !activeDialog()) document.querySelector<HTMLInputElement>('.history-search input')?.focus();
    });
  }

  function focusComposer() {
    requestAnimationFrame(() => { if (!activeDialog()) document.getElementById('prompt')?.focus(); });
  }
  function switchCore() { void changeCore(core() === 'daily' ? 'work' : 'daily'); }

  const binding = shortcutPreferences.binding;
  const hint = (id: ShortcutId) => formatShortcut(binding(id), shortcutPreferences.platform());
  const shortcutTitle = (id: ShortcutId, label: string) => {
    const keys = hint(id);
    return keys ? label + ' (' + keys + ')' : label;
  };
  const shortcutHandlers = {
    openPalette: { enabled: () => !palette(), run: openPalette },
    sendMessage: {
      enabled: () => Boolean(view()) && !palette() && !turns.sendBlocked(),
      run: () => { void sendPrompt(); },
    },
    closeDialog: {
      enabled: () => !document.querySelector('.session-action-menu:popover-open, .workspace-tools:popover-open, .compose-options:popover-open') &&
        Boolean(palette() || panel() || mobileNav() || todoAvailable() && todoOpen()),
      run: () => {
        if (palette()) setPalette(false);
        else if (panel()) setPanel(null);
        else if (mobileNav()) closeNavigation();
        else showTodo(false);
      },
    },
    openPreferences: { enabled: () => Boolean(boot()), run: openPreferences },
    searchHistory: { enabled: () => Boolean(view()), run: openHistorySearch },
    newSession: {
      enabled: () => Boolean(boot()?.project) && !loading() && !navigationBlocked(),
      run: () => { void newSession(); },
    },
    focusComposer: { enabled: () => Boolean(view()), run: focusComposer },
    switchCore: { enabled: () => !navigationBlocked(), run: switchCore },
  };
  const handleKeys = shortcutKeyHandler(id => shortcutPreferences.ready() ? binding(id) : null, shortcutHandlers);

  async function changeProjectValue(project: Project) {
    setPalette(false);
    if (project.id === boot()?.project?.id) return;
    await openProject(project.root);
  }

  async function selectProviderValue(id: string) {
    setPalette(false);
    await changeModel(id);
  }

  function quickActions(): CommandItem[] {
    if (!boot()) return [];
    const work = core() === 'work', ready = Boolean(view()), idle = !navigationBlocked() && !loading();
    const actions: CommandItem[] = [];
    const add = (slug:string, label:string, icon:CommandItem['icon'], run:()=>void, keywords='', shortcut?:ShortcutId) => {
      actions.push({kind:tr('commandActions','快捷操作'), slug, label, icon, keywords,
        shortcut:shortcut ? hint(shortcut) : undefined,
        action:() => { setPalette(false); setMobileNav(false); run(); }});
    };
    const shortcut = (id:ShortcutId, slug:string, label:string, icon:CommandItem['icon'], keywords='') => {
      const handler = shortcutHandlers[id];
      if (handler.enabled()) add(slug,label,icon,() => { if (handler.enabled()) handler.run(); },keywords,id);
    };
    if (work && !ready && idle) add('project',say('pickProject'),FolderOpen,() => void chooseProject());
    if (idle) shortcut('newSession','new',say('new'),MessageSquarePlus);
    if (ready) {
      shortcut('searchHistory','history',tr('historySearch','搜索会话'),Search,'search');
      if (work && !pluginWorkspace()) {
        add('agent',tr('agentPanel','任务控制'),Gauge,() => document.getElementById('open-agent-controls')?.click(),
          [t('runPause'),t('runGuide'),t('hookEvents'),'hooks'].join(' '));
        add('todo',tr('tasks','任务清单'),ListTodo,() => showTodo(true),'tasks');
        add('files',say('source'),FolderOpen,() => openTool('files'),'files');
        if (idle && !backgroundId()) add('git',tr('gitTitle','Git 与工作树'),GitBranch,
          () => document.getElementById('open-project-git')?.click(),'worktree branch');
        if (view()?.edits.length || editNeedsAttention()) add('review',editPanelTitle(),ShieldCheck,openReview,'diff');
        if (idle) add('project',say('pickProject'),FolderOpen,() => void chooseProject());
      }
      if (!pluginWorkspace()) shortcut('focusComposer','',tr('shortcutFocusComposer','聚焦消息输入框'),TextCursorInput,'focus');
    }
    if (!turns.busy()) {
      add('models',tr('models','模型服务'),Bot,() => openPreferences('models'),'model '+t('modelSettings'));
      if (ready) {
        add('context',tr('contextBudget','上下文预算'),BarChart3,() => runFeature('context-budget'));
        add('usage',tr('reportUsage','用量明细'),BarChart3,() => runFeature('usage-report'),'tokens');
        add('schedule',tr('scheduledMessages','定时消息'),Clock,() => runFeature('scheduled-messages'));
        add('reminders',tr('reminders','定时提醒'),Bell,() => runFeature('reminders'));
        if (idle) {
          add('rename',tr('sessionRename','重命名会话'),Pencil,() => runFeature('session-rename'));
          add('backup',tr('sessionArchive','本地会话备份'),Archive,() => runFeature('session-local-archive'),
            'export markdown json '+t('sessionExportMarkdown'));
        }
      }
      add('skills',tr('skills','技能'),BookOpen,() => openExtension('skills'));
      add('plugins',tr('plugins','插件'),Puzzle,() => openExtension('plugins'));
      shortcut('openPreferences','settings',tr('shortcutOpenPreferences','打开设置'),Settings2,tr('settings','设置'));
      add('appearance',tr('personalization','个性化'),Palette,() => openPreferences('personalization'),
        [t('replyPhrases'),t('component.generation'),t('startupGreeting'),t('updateCheck')].join(' '));
      add('shortcuts',tr('shortcuts','快捷键'),Keyboard,() => openPreferences('shortcuts'));
      add('permissions',tr('permissions','权限与沙箱'),ShieldCheck,() => openPreferences('permissions'));
      if (ready) add('runtime',tr('runtime','功能组件'),Boxes,() => openPreferences('runtime'));
    }
    shortcut('switchCore','switch',tr('shortcutSwitchCore','切换日常与工作'),ArrowLeftRight);
    return actions;
  }

  function commands(): CommandItem[] {
    const actions = quickActions();
    if (navigationBlocked() || loading()) return actions;
    const project = boot()?.project;
    return [
      ...actions,
      ...screens().pages.map(page => ({
        kind:tr('plugins','插件'), label:page.view.title, icon:Puzzle, keywords:page.plugin,
        action:() => openPluginPage(page.key),
      })),
      ...(core() === 'work' ? boot()?.projects ?? [] : []).map(item => ({
        kind:say('project'), label:item.name, icon:FolderOpen, current:item.id === project?.id,
        keywords:item.root, action:() => void changeProjectValue(item),
      })),
      ...sessions().map(session => ({
        kind:say('sessions'), label:sessionTitle(session), icon:MessagesSquare, current:session.id === view()?.session.id,
        action:() => { setPalette(false); void selectSession(session.id); },
      })),
      ...(project && !updatingModel() ? savedModels() : []).map(provider => ({
        kind:tr('model','模型'), label:[provider.model,provider.planLabel || provider.name].filter(Boolean).join(' · '),
        keywords:provider.name, icon:Bot, current:provider.id === activeProvider()?.id,
        action:() => void selectProviderValue(provider.id),
      })),
    ];
  }

  onMount(() => {
    onCleanup(viewPreferences.onTemporary(()=>notify(t('preferencesInMemory'))));
    setLang(lang());
    narrow.addEventListener('change', syncNavigationLayout);
    onCleanup(() => narrow.removeEventListener('change', syncNavigationLayout));
    const stopWatchingComposition = watchShortcutComposition();
    onCleanup(stopWatchingComposition);
    document.addEventListener('keydown', handleKeys);
    window.addEventListener('storage', shortcutPreferences.storageChanged);
    applyTheme();
    const syncPet = () => { void syncDesktopCompanion().catch(() => {}); };
    onCleanup(connectPet());
    const stopPetChat = window.nuvoraWindow?.observeCompanionChat?.(() => setCompanionRequested(true));
    const stopPetVisibility = window.nuvoraWindow?.observeDesktopPet?.(updateDesktopPetVisibility);
    void readDesktopPetVisibility();
    const onPetPreference = (event: StorageEvent) => {
      if (event.key === 'nuvora.petSource' && !navigationBlocked() && boot())
        void loadWorkspace(view()?.session.id, core(), true).catch(() => {});
      else if (event.key && ['nuvora.pet', 'nuvora.petFollow', 'nuvora.petFrequency'].includes(event.key)) {
        setAppearanceRevision(value => value + 1);
        syncPet();
      }
    };
    window.addEventListener('storage',onPetPreference);
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotion.addEventListener('change', syncPet);
    onCleanup(() => {
      stopPetChat?.();
      stopPetVisibility?.();
      window.removeEventListener('storage', onPetPreference);
      reducedMotion.removeEventListener('change', syncPet);
    });
    const appearanceReady = restoreAppearance().then(() => {
      paintBg();
      setAppearanceRevision(value => value + 1);
      syncPet();
    }).catch(() => {});
    features = installFeatures({
      boot, overview, view, revision: () => epoch, loading, conversation: turns, openHistoryMatch, openHistorySearch,
      acceptHistory({ sessions, usage, coreUsage, syncRevision, historyRevision, editRecovery }, next) {
        batch(() => {
          setBoot(current => current && { ...current, sessions, usage, coreUsage, syncRevision, historyRevision, editRecovery });
          showSession(next);
          const currentOverview = overview();
          if (currentOverview) turns.reconcile(currentOverview);
        });
      },
      async reload(id = '', project) {
        if (project && project !== projectId) {
          selectWorkspaceProject(project);
          setMobileNav(false);
        }
        await loadWorkspace(id);
      },
      async send() { setPanel(null); await sendPrompt(); },
      focusTaskReview(id) {
        setPageKey('');
        setTodoOpen(false);
        requestAnimationFrame(() => {
          const target = document.getElementById('task-run-' + id);
          target?.focus({preventScroll:true});
          target?.scrollIntoView({block:'center'});
        });
      },
      async focusChat() {
        if (activeDialog()) return;
        setMobileNav(false);
        setPanel(null);
        setTodoOpen(false);
        const main = boot()?.sessions.find(session => session.main);
        if (main && main.id !== view()?.session.id) {
          if (navigationBlocked()) { notify(t('processing')); return; }
          await selectSession(main.id);
          if (main.id !== view()?.session.id || activeDialog()) return;
        }
        if (pluginWorkspace()) showBuiltinConversation();
        else setPageKey('');
        focusComposer();
      },
      appearanceChanged() {
        setColorTheme(pref('theme'));
        setLocaleState(lang());
        setAppearanceRevision(value => value + 1);
        syncPet();
      },
    });
    const url = new URL(location.href);
    const companionLaunch = url.searchParams.get('companion') === '1';
    const root = document.getElementById('root')!;
    const workspaceReady = loadWorkspace();
    const launch = (async () => {
      try {
        if (!companionLaunch && pref('intro') === 'on' && motionAllowed()) await Promise.all([appearanceReady, workspaceReady]);
        if (!companionLaunch) await presentLaunch();
      } finally {
        root.removeAttribute('data-launching');
        root.inert = false;
      }
    })().catch(() => {});
    void Promise.all([workspaceReady, launch]).then(() => {
      if (companionLaunch) {
        url.searchParams.delete('companion');
        history.replaceState(null, '', url);
        setCompanionRequested(true);
      } else {
        if (firstRun && boot()) {
          viewPreferences.setItem('nuvora.welcome', 'pending');
          setWelcomeOpen(true);
        }
      }
    });
  });
  onCleanup(() => {
    workspaceLoad?.abort();
    features?.dispose();
    document.removeEventListener('keydown', handleKeys);
    window.removeEventListener('storage', shortcutPreferences.storageChanged);
    window.clearTimeout(noticeTimer);
  });

  return <ComponentWidgets.Provider value={components}><div class="app-frame" data-core={core()} style={{ "--sidebar-width": sidebarOverride() ? sidebarWidth() + "px" : undefined, "--inspector-width": inspectorOverride() ? inspectorWidth() + "px" : undefined }}
    classList={{ 'nav-open': mobileNav(), 'nav-collapsed': sidebarHidden(), 'plugin-workspace': pluginWorkspace() }}>
    <Titlebar scope={titlebarScope()} plugins={overview()?.plugins??[]} theme={overview()?.themePlugin??''} label={key=>tr(key,key)}
      search={openPalette} settings={()=>void openPreferences()} start={
        <div class="topbar-start">
          <button class="icon-button desktop-menu" title={say('sessions')} aria-label={say('sessions')}
            aria-controls="workspace-navigation" aria-expanded={!sidebarHidden()} onClick={toggleSidebar}>
            <PanelLeft size={16} aria-hidden="true" />
          </button>
          <button ref={navigationToggle} class="icon-button mobile-menu" title={say('sessions')} aria-label={say('sessions')}
            aria-controls="workspace-sidebar" aria-expanded={mobileNav()} onClick={openNavigation}>
            <PanelLeft size={17} aria-hidden="true" />
          </button>
          <div class="side-brand" style={component('brand')}><ComponentWidget name="brand" label="Narrow Signal"
            fallback={<><img class="brand-mark" src="/icon.png" alt="" /><span class="brand-name">Narrow <span>Signal</span></span></>} /></div>
        </div>
      } actions={
        <div class="topbar-actions">
          <button class="top-action command-button search-shortcut" onClick={openPalette} aria-label={commandLabel()}
            title={shortcutTitle('openPalette', commandLabel())} aria-keyshortcuts={binding('openPalette') ?? undefined}>
            <Search size={15} aria-hidden="true" />
            <Show when={hint('openPalette')}><kbd aria-hidden="true">{hint('openPalette')}</kbd></Show>
          </button>
        </div>
      } />

    <aside id="workspace-sidebar" class="sidebar" style={component('sidebar')} aria-label={say('workspace')}
      inert={narrowLayout() && !mobileNav()}>
      <nav class="activity-rail" aria-label={say('workspace')}>
        <button class="rail-button" title={say('sessions')} aria-label={say('sessions')}
          aria-pressed={!panel() && !todoOpen() && !pageKey()} onClick={() => { setPageKey(''); setPanel(null); setTodoOpen(false); setSidebarHidden(false); }}>
          <MessagesSquare size={19} aria-hidden="true" />
        </button>
        <Show when={core() === 'work' && view()}>
          <button class="rail-button" data-feature="files" title={say('source')} aria-label={say('source')}
            aria-pressed={panel() === 'files'} onClick={() => openTool('files')}><FolderOpen size={19} aria-hidden="true" /></button>
        </Show>
        <div class="rail-spacer" />
        <button class="rail-button" data-feature="tools" popovertarget="workspace-tools" title={tr('more', '更多')}
          aria-label={tr('more', '更多')}><Ellipsis size={20} aria-hidden="true" /></button>
        <div ref={workspaceTools} id="workspace-tools" class="workspace-tools" popover="auto" role="group" aria-label={tr('more', '更多')}>
          <Show when={boot()}>
            <button class="footer-link" data-feature="skills" onClick={() => openExtension('skills')}><BookOpen size={16} /><span>{tr('skills', 'Skills')}</span></button>
            <button class="footer-link" data-feature="plugins" onClick={() => openExtension('plugins')}><Puzzle size={16} /><span>{tr('plugins', '插件')}</span></button>
            <Show when={screens().main}>{main =>
              <button class="footer-link plugin-page-link" onClick={() => openPluginPage('')} title={main().plugin}>
                <MessagesSquare size={16} /><span>{main().view.title}</span>
              </button>
            }</Show>
            <For each={screens().pages}>{page =>
              <button class="footer-link plugin-page-link" title={page.plugin} onClick={() => openPluginPage(page.key)}>
                <Puzzle size={16} /><span>{page.view.title}</span>
              </button>
            }</For>
          </Show>
          <UsageSummary core={core()} locale={locale()} messages={view()?.messages || []} project={boot()?.usage} total={boot()?.coreUsage} live={streamUsage()} busy={busy()} disabled={!view()} />
        </div>
        <button class="rail-button" data-feature="preferences" disabled={!boot()} onClick={() => openPreferences()}
          title={shortcutTitle('openPreferences', tr('settings', '设置'))} aria-label={tr('settings', '设置')}
          aria-keyshortcuts={binding('openPreferences') ?? undefined}><Settings2 size={19} aria-hidden="true" /></button>
      </nav>

      <div id="workspace-navigation" class="sidebar-content" inert={!narrowLayout() && sidebarHidden()}>
        <ComponentWidget name="sidebar" label={say('workspace')} />
        <div class="sidebar-top">
          <div class="core-switch" data-active={core()} role="group" aria-label={say('workspace')}>
            <button classList={{ active: core() === 'daily' }} aria-pressed={core() === 'daily'} disabled={navigationBlocked()}
              aria-keyshortcuts={core() === 'work' ? binding('switchCore') ?? undefined : undefined}
              title={core() === 'work' ? shortcutTitle('switchCore', tr('dailyCore', '日常')) : undefined}
              onClick={() => void changeCore('daily')}>{tr('dailyCore', '日常')}</button>
            <button classList={{ active: core() === 'work' }} aria-pressed={core() === 'work'} disabled={navigationBlocked()}
              aria-keyshortcuts={core() === 'daily' ? binding('switchCore') ?? undefined : undefined}
              title={core() === 'daily' ? shortcutTitle('switchCore', tr('workCore', '工作')) : undefined}
              onClick={() => void changeCore('work')}>{tr('workCore', '工作')}</button>
          </div>
          <button ref={navigationClose} class="icon-button mobile-close" title={tr('close', '关闭')} aria-label={tr('close', '关闭')} onClick={closeNavigation}>
            <X size={17} aria-hidden="true" />
          </button>
        </div>
        <div class="sidebar-session-actions">
          <button class="sidebar-new" disabled={!shortcutHandlers.newSession.enabled()}
            title={shortcutTitle('newSession', say('new'))} aria-label={say('new')}
            aria-keyshortcuts={binding('newSession') ?? undefined} onClick={shortcutHandlers.newSession.run}>
            <MessageSquarePlus size={16} aria-hidden="true" /><span>{say('new')}</span>
          </button>
          <button class="sidebar-new history-shortcut" data-feature="history" disabled={!view()} onClick={openHistorySearch}
            title={shortcutTitle('searchHistory', tr('historySearch', '搜索会话'))}
            aria-label={tr('historySearch', '搜索会话')} aria-keyshortcuts={binding('searchHistory') ?? undefined}>
            <Search size={16} aria-hidden="true" /><span>{tr('historySearch', '搜索会话')}</span>
          </button>
        </div>
        <Show when={core() === 'work' && boot()}>
          <div class="project-picker">
            <div class="sidebar-section-heading">
              <label for="project-select">{say('project')}</label>
              <button class="icon-button project-add subtle-link" title={say('pickProject')} aria-label={say('pickProject')}
                disabled={navigationBlocked()} onClick={() => void chooseProject()}><Plus size={16} aria-hidden="true" /></button>
            </div>
            <div class="project-select-wrap" title={boot()?.project?.root}>
              <FolderOpen size={16} aria-hidden="true" />
              <select id="project-select" value={boot()?.project?.root || ''} disabled={navigationBlocked()} onChange={changeProject} aria-label={say('project')}>
                <Show when={!boot()?.project}><option value="" disabled>{say('pickProject')}</option></Show>
                <For each={boot()?.projects || []}>{project => <option value={project.root} selected={project.root === boot()?.project?.root}>{project.name}</option>}</For>
              </select>
            </div>
          </div>
        </Show>
        <div class="sidebar-section-heading session-heading">{say('sessions')}</div>
        <div class="session-list" style={component('sessions')} aria-label={say('sessions')}>
          <ComponentWidget name="sessions" label={say('sessions')} />
          <For each={sessions()}>{session =>
            <div class="session-list-item">
              <button class="session-row" disabled={navigationBlocked()} classList={{ selected: view()?.session.id === session.id }}
                aria-current={view()?.session.id === session.id ? 'page' : undefined} title={sessionTitle(session)} onClick={() => void selectSession(session.id)}>
                <Show when={session.pinned}><Pin size={13} aria-hidden="true" /></Show><span class="session-label">{sessionTitle(session)}</span>
              </button>
              <SessionActions session={session} title={sessionTitle(session)} disabled={navigationBlocked() || loading() || turns.deleting(session.id)}
                label={key => tr(key, key)} choose={action => void runSessionAction(session, action)} />
            </div>
          }</For>
        </div>
        <ResizeHandle label={tr('resizeSidebar', '调整侧栏宽度')} value={sidebarWidth} change={setSidebarWidth} min={200} max={360} storage="sidebarWidth" />
      </div>
    </aside>
    <button class="mobile-scrim" aria-hidden={!mobileNav()} tabindex={mobileNav() ? 0 : -1} aria-label={tr('close', '关闭导航')} onClick={closeNavigation} />

    <main class="main-stage" data-core={core()}>
      <Show when={core() === 'daily'}><div class="daily-appearance" aria-hidden="true" /></Show>

      <Show when={!loading()} fallback={<section class="loading-state"><span class="loading-mark"><span></span><span></span><span></span></span><p>{say('loading')}</p></section>}>
        <Show when={!error()} fallback={<section class="error-state"><div class="error-icon">!</div><h1>{say('failed')}</h1><p>{error()}</p><button class="button primary" onClick={() => void loadWorkspace()}>{tr('retry', '重试')}</button><button class="button quiet" onClick={() => openPreferences()}>{tr('settings', '设置')}</button></section>}>
          <Show when={boot()?.project && !pluginWorkspace()}>
            <header class="conversation-heading" style={component('conversation-header')} classList={{ 'project-banner': core() === 'work' }}>
              <div class="conversation-location">
                <Show when={core() === 'work'}>
                  <span class="project-crumb" title={boot()?.project?.root}><FolderOpen size={15} aria-hidden="true" /><span>{boot()?.project?.name}</span></span>
                  <ChevronRight class="breadcrumb-sep" size={13} aria-hidden="true" />
                </Show>
                <h1 title={currentTitle()}>{turns.deleting()?tr('sessionDeleting','正在删除会话…'):currentTitle()}</h1>
              </div>
              <ComponentWidget name="conversation-header" label={currentTitle()} />
              <div class="conversation-actions" inert={turns.deleting()}>
                <Show when={core()==='work' && view()?.session.id} keyed>{session=>
                  <GitPanel session={session} root={boot()!.project!.root} busy={busy()||Boolean(backgroundId())}
                    readOnly={view()?.control?.readOnly===true} open={root=>void openProject(root)}
                    draft={turns.draft()} use={turns.editDraft} reload={()=>loadWorkspace(session)}/>
                }</Show>
                <Show when={view()?.edits.length || editNeedsAttention()}>
                  <button class="icon-button review-trigger" classList={{ 'needs-attention': editNeedsAttention() }}
                    onClick={openReview} title={editPanelTitle()} aria-label={editPanelTitle()}>
                    <ShieldCheck size={17} aria-hidden="true" />
                    <Show when={pendingEdits().length}><span>{pendingEdits().length}</span></Show>
                  </button>
                </Show>
                <Show when={todoAvailable()}>
                  <button ref={todoToggle} class="icon-button todo-toggle" data-feature="tasks" title={tr('tasks', '任务清单')}
                    aria-label={tr('tasks', '任务清单')} aria-expanded={todoOpen()} aria-controls={todoOpen() ? 'workspace-todos' : undefined}
                    onClick={() => showTodo(!todoOpen())}><ListTodo size={18} aria-hidden="true" /></button>
                </Show>
              </div>
            </header>
          </Show>
          <div class="work-area" inert={turns.deleting()} aria-busy={turns.deleting()}>
            <section class="conversation-column">
              <Show when={pluginScreen()} keyed fallback={<ConversationMessages view={view()} locale={locale()} approval={boot()?.settings.approval}
                emptyTitle={welcomeKey() ? tr(welcomeKey(), say('promptDaily')) : say('promptDaily')}
                newMessages={newMessages()} busy={turns.busy()} live={turns.live} draft={turns.draft()}
                failure={turns.failure()} canRetry={turns.canRetry()}
                retry={() => turns.retry()} dismissFailure={turns.dismissFailure}
                importing={turns.importing()} recoverAttachments={turns.recoverAttachments} recoverSkills={turns.recoverSkills}
                openModels={() => openPreferences('models')}
                openReview={openReview} openSource={openSource} fork={createSession} selectSession={selectSession} decidePlan={decidePlan} decidePluginCall={decidePluginCall}
                resume={id=>void turns.send(id)} addReadTarget={turns.addReadTarget} readTargets={turns.editSources()}
                activeTool={toolRun()??backgroundId()} stopPluginCall={stopPluginCall}
                notify={notify} say={say} tr={tr} />}>{screen =>
                <PluginScreen screen={screen} session={view()} core={core()} locale={locale()}
                  dark={colorTheme() === 'dark'} stream={turns.stream()} busy={busy()} stop={turns.stop}
                  close={() => screen.main ? showBuiltinConversation() : setPageKey('')}
                  insert={text => {
                    const combined = [turns.draft(), text].filter(Boolean).join('\n');
                    if (combined.length > promptTextLimit) {
                      notify(t('limit') + ' · ' + promptTextLimit);
                      return false;
                    }
                    turns.editDraft(combined);
                    if (pluginWorkspace() || screens().main?.view.surface === 'workspace') showBuiltinConversation();
                    else setPageKey('');
                    focusComposer();
                    return true;
                  }} />
              }</Show>
              <Show when={!pluginWorkspace() && boot() && (boot()!.project || core() === 'work')}>
                <Composer commands={quickActions} openPalette={openPalette} selectSession={selectSession} updateControl={(id,control)=>setView(state=>state?.session.id===id?{...state,control}:state)} conversation={turns} core={core()} boot={boot()} openPlugins={() => setPanel('plugins')} active={activeProvider()} updatingModel={updatingModel()}
                  updatingApproval={updatingApproval()} appearanceRevision={appearanceRevision()} addModel={() => openPreferences('models-add')}
                  needProject={core() === 'work' && !boot()?.project}
                  openProject={() => void chooseProject()}
                  inspectFiles={() => setPanel('files')} saveModel={saveModel} saveApproval={saveApproval}
                  sendPrompt={sendPrompt} notify={notify} say={say} tr={tr} />
              </Show>
            </section>
            <Show when={todoAvailable() && todoOpen()}>
              <aside id="workspace-todos" class="todo-dock" style={component('todos')} aria-labelledby="workspace-todos-title">
                <header class="todo-dock-heading"><ListTodo size={16} aria-hidden="true" />
                  <h2 ref={todoHeading} id="workspace-todos-title" tabindex={-1}>{tr('tasks', '任务清单')}</h2>
                  <Show when={tasks().length}><span class="todo-progress-count">{completedTasks()} / {tasks().length}</span></Show>
                  <button class="icon-button" title={tr('close', '关闭')} aria-label={tr('close', '关闭')}
                    onClick={() => showTodo(false)}><X size={16} aria-hidden="true" /></button>
                </header>
                <Show when={tasks().length}>
                  <progress class="todo-progress" value={completedTasks()} max={tasks().length} aria-label={tr('taskProgress', '任务进度')} />
                </Show>
                <div class="task-content todo-dock-body">
                  <ComponentWidget name="todos" label={tr('tasks', '任务清单')} />
                  <section class="todo-panel">
                    <div class="todo-items" innerHTML={taskMarkup()} />
                    <form id="add-task" class="taskform">
                      <input name="task" required maxLength={400} value={todoDraft()}
                        aria-label={tr('taskPlaceholder', '添加一项任务…')} placeholder={tr('taskPlaceholder', '添加一项任务…')}
                        onInput={event => setTodoDraft(event.currentTarget.value)} />
                      <button type="submit" aria-label={tr('add', '添加')} title={tr('add', '添加')}><Plus size={16} aria-hidden="true" /></button>
                    </form>
                    <label class="checkrow todo-auto">
                      <input type="checkbox" data-act="task-auto" checked={Boolean(view()?.session.task_auto)} disabled={busy()} />
                      <span>{tr('taskAuto', '确认完成后自动运行下一项')}</span>
                    </label>
                  </section>
                </div>
              </aside>
            </Show>
          </div>
        </Show>
      </Show>
    </main>

    <Presence when={Boolean(panel())} kind="panel" motionKey={panel()}><div class="panel-scrim" onClick={() => setPanel(null)} /><aside class="context-panel" style={component('inspector')} aria-label={say('panel')}>
      <header class="panel-heading"><h2>{shownPanel() === 'review' ? editPanelTitle() : shownPanel() === 'files' ? say('files') : shownPanel() === 'history' ? tr('historySearch', '搜索历史') : shownPanel() === 'skills' ? tr('skills', 'Skills') : shownPanel() === 'plugins' ? tr('plugins', '插件') : say('context')}</h2><button class="icon-button" title={tr('close', '关闭')} aria-label={tr('close', '关闭')} onClick={() => setPanel(null)}><X size={16} /></button></header>
      <ComponentWidget name="inspector" label={say('panel')} />
      <ResizeHandle label={tr('resizeInspector', '调整检查器宽度')} value={inspectorWidth} change={setInspectorWidth} min={300} max={720} storage="inspectorWidth" reverse />
      <Show when={shownPanel() === 'review'}><div class="panel-content review-content">
        <Show when={boot()?.editRecovery?.length}><p role="alert">{boot()!.editRecovery!.join(' · ')}</p><button class="button quiet" data-act="edit-recover">{tr('retry', '重试恢复')}</button></Show>
        <Show when={view()?.edits.length} fallback={<p class="panel-help">{tr('noChanges', '没有待审核的文件改动')}</p>}><div innerHTML={fileReviewGroups(view()!.edits)} /></Show>
      </div></Show>
      <Show when={shownPanel() === 'files'}><div class="panel-content files-content">
        <label class="file-filter"><Search size={14} />
          <input placeholder={tr('filter', '筛选文件')} value={fileQuery()} onInput={event => setFileQuery(event.currentTarget.value)} />
        </label>
        <Show when={selectedFile()} keyed>{target=>
          <SourcePreview target={target} locale={locale()} selected={contextFiles().includes(target.path)}
            close={()=>setSelectedFile(undefined)} toggle={()=>toggleContext(target.path)} notify={notify}/>
        }</Show>
        <div class="file-list"><FileTree files={overview()?.files || []} filter={fileQuery()} open={path => openSource({path})} /></div>
        <Show when={pendingEdits().length}><div class="panel-callout"><ShieldCheck size={15} />
          <div><strong>{say('review')}</strong><small>{pendingEdits().map(edit => edit.path).slice(0, 2).join(' · ')}</small></div>
          <button class="subtle-link" onClick={openReview}>→</button>
        </div></Show>
      </div></Show>
      <Show when={shownPanel() === 'history'}>
        <HistorySearchPanel state={historySearch} core={core()} locale={locale()} untitled={say('new')} openMatch={openHistoryMatch} tr={tr} />
      </Show>
      <Show when={shownPanel() === 'skills'}>
        <div class="panel-content skill-content">
          <p class="panel-help">{tr('skillHelp', '选择用于下一轮的 Skills')}</p>
          <Show when={turns.availableSkills().length}
            fallback={<div class="panel-empty"><BookOpen size={21} /><p>{tr('noSkills', '没有可用的 Skills')}</p></div>}>
            <div class="skill-select-list"><For each={turns.availableSkills()}>{skill =>
              <label class="skill-select-row">
                <input type="checkbox" checked={selectedSkills().includes(skill.id)} onChange={event=>{
                  toggleSkill(skill.id);
                  event.currentTarget.checked=selectedSkills().includes(skill.id);
                }} />
                <span>
                  <strong>{skill.name}</strong>
                  <Show when={skill.description}><small>{skill.description}</small></Show>
                  <small>{skill.source.startsWith('generated/') ? tr('skillGenerated', '本地创建') : skill.source}</small>
                </span>
              </label>
            }</For></div>
          </Show>
          <button class="button quiet full-width" onClick={() => openPreferences('skills')}>{tr('skillAdvanced', 'AI 起草和导入')}</button>
        </div>
      </Show>
      <Show when={shownPanel() === 'plugins'}><div class="panel-content plugin-content"><Show when={window.nuvoraWindow}><button class="subtle-link" onClick={()=>resetTitlebar(titlebarScope())}>{tr('titlebarReset','恢复默认标题栏')}</button></Show><p class="panel-help">{tr('pluginSelectionHelp', '启用的工具会自动用于适用的对话，执行前遵循你的审批设置。')}</p><Show when={overview()?.plugins.length} fallback={<div class="panel-empty"><Puzzle size={21} /><p>{tr('noPlugins', '还没有安装插件')}</p></div>}><div class="plugin-select-list"><For each={overview()?.plugins || []}>{plugin => {
        const applicable = () => plugin.manifest.modes.includes(core() === 'daily' ? 'chat' : mode());
        return <article class="plugin-select-row"><div class="plugin-select-top"><strong>{plugin.manifest.name}</strong><span classList={{ 'plugin-status': true, on: plugin.enabled }}>{plugin.enabled ? tr('pluginEnabled', '已启用') : tr('pluginDisabled', '已停用')}</span></div><p>{plugin.manifest.description}</p><small>{plugin.manifest.id} · {plugin.manifest.version} · {pluginLabels(plugin.manifest,t)}</small><div class="plugin-select-actions"><Show when={window.nuvoraWindow && !window.nuvoraWindow.safeMode && plugin.enabled && plugin.manifest.titlebar}><label class="settings-check"><input type="checkbox" checked={permitted(titlebarScope(),plugin)} onChange={e=>authorize(titlebarScope(),plugin,e.currentTarget.checked)}/>{tr('titlebarGrant','允许更改此窗口的标题栏（将运行插件的 HTML、CSS 与脚本）')}</label></Show><Show when={plugin.enabled && plugin.manifest.skills?.length && applicable()}><button class="subtle-link" onClick={() => setPanel('skills')}>{tr('skills', '技能')}</button></Show><Show when={providesAppearance(plugin.manifest) && plugin.enabled}><button class="subtle-link" onClick={() => void activatePluginTheme(overview()?.themePlugin === plugin.manifest.id ? '' : plugin.manifest.id)}>
          {overview()?.themePlugin === plugin.manifest.id
            ? tr('pluginResetAppearance','恢复默认外观')
            : plugin.manifest.customization ? tr('customApply','应用外观') : tr('themeUse','应用主题')}
        </button></Show><button class="subtle-link" onClick={() => void togglePlugin(plugin.manifest.id, plugin.enabled ? 'disable' : 'enable')}>{plugin.enabled ? tr('pluginDisable', '停用') : tr('pluginEnable', '启用')}</button></div></article>;
      }}</For></div></Show><button class="button quiet full-width" onClick={() => runFeature('plugin-list')}>{tr('pluginManage', '管理插件')}</button></div></Show>
      <Show when={shownPanel() === 'context'}><div class="panel-content"><div class="context-stat"><span>{say('context')}</span><strong>{contextFiles().length} / 12</strong></div><For each={contextFiles()}>{file => <button class="file-row" onClick={() => toggleContext(file)}><FileCode2 size={15} /><span>{file}</span><X size={14} /></button>}</For><button class="button quiet full-width" onClick={() => setPanel('files')}><FolderOpen size={15} />{say('files')}</button></div></Show>
      <Show when={core() === 'work' && boot()?.nativeTerminal && (shownPanel() === 'files' || shownPanel() === 'context')}>
        <footer class="panel-footer"><button class="footer-link" data-act="project-terminal"><Command size={15} />{tr('projectTerminal', '项目终端')}</button></footer>
      </Show>
    </aside></Presence>

    <Show when={welcomeOpen()}>
      <Welcome core={core()} locale={locale()} theme={colorTheme()} changeLocale={changeLocale} changeTheme={changeTheme}
        finish={(space, configureModel) => void finishWelcome(space, configureModel)} />
    </Show>
    <CommandPalette open={palette()} close={() => setPalette(false)} label={commandLabel()}
      commands={commands} tr={tr} />
    <Presence when={Boolean(notice())} kind="toast"><div class="toast" role="status" aria-live="polite">{shownNotice()}</div></Presence>
  </div></ComponentWidgets.Provider>;
}

render(() => <Main />, document.getElementById('root')!);
