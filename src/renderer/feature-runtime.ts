import { mountShortcutSettings } from './shortcut-settings.js';
import { mountPermissionSettings } from './permission-settings.js';
import type { HistoryMatch, Overview, Project, SessionView, WorkspaceSnapshot } from '../shared/contracts.js';
import type { LiveStatus } from '../shared/live-sync.js';
import { connectWorkspace, getBoot, getView } from '../web/state.js';
import type { WorkspaceBoot } from '../web/state.js';
import { api, core, daily, guardDialogLoad, modal, projectId, toast, workspaceRequest } from '../web/ui.js';
import { err, t } from '../web/i18n.js';
import { confirmDialog, dialogProject, modalError, pickFile, renameSession, selectModelService, selectServiceModel, updateModelEfforts, settings } from '../web/modals.js';
import { activeDialog, clickedBackdrop, revealForFocus } from '../web/modal-focus.js';
import { filterPluginCatalog } from '../web/plugin-catalog.js';
import { filterLocalPlugins } from '../web/plugins.js';
import { paintLiveStatus } from '../web/live-sync.js';
import { reminders, checkReminders, refreshReminders, saveReminder } from '../web/reminders.js';
import { refreshScheduledMessages, saveSchedule, scheduleHistory, scheduledMessages } from '../web/scheduled-messages.js';
import { companionAction, previewPetAction, showCompanion } from '../web/companion.js';
import { showContextBudget } from '../web/context-budget.js';
import { showUsageReport } from '../web/usage-report.js';
import { showProviderAccount } from '../web/provider-account.js';
import { mountChatGptPlan } from '../web/chatgpt-plan.js';
import { confirmRemoval, downloadSessionArchive, holdRemovalActions, showSessionArchive, uploadSessionArchive } from '../web/session-archive.js';
import { loadFileReview } from '../web/file-review.js';
import type { Conversation } from './conversation.js';
import { createTaskActions } from './task-actions.js';
import { createReviewActions } from './review-actions.js';
import { createPreferenceFeatures } from './preference-features.js';
import { createPluginFeatures } from './plugin-features.js';

interface FeatureHost {
  boot(): WorkspaceBoot | undefined;
  overview(): Overview | undefined;
  view(): SessionView | undefined;
  revision(): number;
  loading(): boolean;
  conversation: Conversation;
  acceptHistory(boot: WorkspaceBoot, view: SessionView): void;
  reload(id?: string, project?: string): Promise<void>;
  send(): Promise<void>;
  focusChat(): Promise<void>;
  focusTaskReview(id: string): void;
  openHistoryMatch(match: Pick<HistoryMatch,'session'|'message'>): Promise<void>;
  openHistorySearch(): void;
  appearanceChanged(): void;
}

export function installFeatures(host: FeatureHost) {
  const { conversation } = host;
  const disconnect = connectWorkspace({
    boot: host.boot, overview: host.overview, view: host.view,
    mountChatGptPlan: content=>mountChatGptPlan(content,()=>host.reload(host.view()?.session.id)),
    mountShortcutSettings, mountPermissionSettings, mode: conversation.promptMode, skillIds: conversation.skillIds,
  });
  const listener = new AbortController();
  const { signal } = listener;
  let historyRequest: AbortController | undefined;
  function cancelHistory() {
    historyRequest?.abort();
    historyRequest = undefined;
  }
  async function refreshHistory() {
    const initial = host.view();
    const workspace = host.boot(), project = workspace?.project?.id;
    if (historyRequest || !initial || !workspace || !project || host.loading() || conversation.busy() ||
        document.visibilityState === 'hidden' || signal.aborted) return;
    const request = new AbortController();
    historyRequest = request;
    const ticket = host.revision(), id = initial.session.id;
    const current = () => host.view() === initial && host.revision() === ticket && !conversation.busy() &&
      !request.signal.aborted;
    try {
      const route = 'sync/activity?session=' + encodeURIComponent(id);
      const response = await workspaceRequest(route, undefined, workspace.core, request.signal, project);
      const data = await response.json();
      if (!current()) return;
      if (!response.ok) {
        // A session deleted in another window can no longer be polled.
        // Let the workspace choose its replacement after any dialog closes.
        if (response.status === 404 && data.code === 'session_missing' && !activeDialog() && !conversation.importing())
          await host.reload();
        return;
      }
      const { revision, pluginRevision, historyRevision, sessionUpdated, status } = data as {
        revision: number; pluginRevision?: string; historyRevision?: number; sessionUpdated: number; status?: LiveStatus;
      };
      if (status) paintLiveStatus(status);
      if (pluginRevision !== undefined && pluginRevision !== workspace.pluginRevision) {
        await host.reload(id);
        return;
      }
      if (revision === workspace.syncRevision && historyRevision === workspace.historyRevision &&
          sessionUpdated === initial.session.updated) return;
      const { boot, view } = await api<WorkspaceSnapshot>(
        'workspace?overview=0&session=' + encodeURIComponent(id), undefined, workspace.core, request.signal, project);
      if (current() && boot.core === workspace.core && boot.project?.id === project &&
          view?.session.id === id && view.session.project === project) {
        host.acceptHistory(boot, view);
      }
    } catch {
      // The next poll retries while local history stays available.
    } finally {
      if (historyRequest === request) historyRequest = undefined;
    }
  }
  const tasks = createTaskActions(host);
  const reviews = createReviewActions({
    view: host.view, revision: host.revision,
    async reload(id) {
      if (!id) return host.reload();
      if (!host.loading() && host.view()?.session.id === id) await conversation.reload(id);
    },
  });
  const preferences = createPreferenceFeatures({ ...host, refreshHistory });
  const plugins = createPluginFeatures({
    conversation, reload: host.reload, reloadSession: () => host.reload(host.view()?.session.id),
  });

  async function chooseProject(root?: string, pick = false, returnTo = '', source?: HTMLElement) {
    const revision = host.revision();
    const button = source instanceof HTMLButtonElement ? source : source?.querySelector('button');
    if (button?.disabled) return;
    if (button) button.disabled = true;
    try {
      const { project } = await api<{ project: Project | null }>('project', pick ? { pick: true } : { root }, 'work');
      if (!project || daily || revision !== host.revision()) return;
      if (!returnTo && (!source || source.isConnected)) modal.close();
      await host.reload('', project.id);
      if (!returnTo || !modal.open || !source?.isConnected || host.boot()?.project?.id !== project.id) return;
      if (returnTo === 'reminders') await reminders();
      else await settings(returnTo);
    } finally { if (button) button.disabled = false; }
  }

  async function action(act: string, value: string, element?: HTMLElement) {
    if (act === 'companion-chat') {
      if (modal.open && modal.querySelector('.companion-body')) modal.close();
      await host.focusChat();
      return;
    }
    if (conversation.busy() && !['close', 'companion', 'companion-action'].includes(act)) {
      toast(t('processing'));
      return;
    }
    if (act === 'close') { modal.close(); return; }
    if (act === 'project-terminal') {
      const button = element instanceof HTMLButtonElement ? element : undefined;
      if (button) button.disabled = true;
      try { await api('project/terminal', {}); } finally { if (button) button.disabled = false; }
      return;
    }
    if (act.startsWith('edit-') || act.startsWith('edits-')) { await reviews.decide(act, value, element); return; }
    if (act === 'toggle-task' || act === 'remove-task') {
      await tasks.update(act === 'toggle-task' ? 'toggle' : 'remove', value, element);
      return;
    }
    if (['task-up', 'task-down', 'task-select', 'task-auto'].includes(act)) {
      await tasks.update(act.slice(5), value, element);
      return;
    }
    if (act === 'task-edit') { tasks.openEditor(value); return; }
    if (act === 'task-run') { await tasks.run(value); return; }
    if (act === 'task-jump') { host.focusTaskReview(value); return; }
    if (act === 'task-retry-ask') { confirmDialog('task-retry', t('taskRetry'), t('taskRetryHint'), value); return; }
    if (act === 'task-accept' || act === 'task-retry') {
      await tasks.review(value, act === 'task-accept' ? 'accept' : 'retry', element);
      return;
    }
    if (act === 'reminders' || act === 'reminder-edit') {
      if (host.boot()?.project) await reminders(value || undefined);
      else dialogProject('reminders');
      return;
    }
    if (act === 'scheduled-messages' || act === 'scheduled-edit') { await scheduledMessages(value || undefined); return; }
    if (act === 'scheduled-history') { await scheduleHistory(value); return; }
    if (['scheduled-remove', 'scheduled-retry', 'scheduled-pause', 'scheduled-resume', 'scheduled-run',
         'reminder-remove', 'reminder-pause', 'reminder-resume'].includes(act)) {
      const button = element instanceof HTMLButtonElement ? element : undefined;
      const [group, command] = act.split('-');
      const scheduled = group === 'scheduled';
      const form = modal.querySelector<HTMLElement>(scheduled ? '#schedule-form' : '#reminder-form');
      const expectedRevision=button?.closest<HTMLElement>('[data-revision]')?.dataset.revision;
      if (button) button.disabled = true;
      try {
        const saved=await api<{revision?:string}>(scheduled ? 'schedule' : 'reminder', { action: command, id: value, expectedRevision });
        if (!modal.open || !(form ?? element)?.isConnected) return;
        if(saved.revision&&form?.dataset.id===value&&form.dataset.revision===expectedRevision)
          form.dataset.revision=saved.revision;
        if (command === 'remove' && form?.dataset.id === value) {
          if (scheduled) await scheduledMessages();
          else await reminders();
        } else if (scheduled) await refreshScheduledMessages();
        else await refreshReminders();
      } finally { if (button) button.disabled = false; }
      return;
    }
    if (act === 'reminder-native' && element instanceof HTMLInputElement) {
      const enabled = element.checked;
      element.disabled = true;
      try { await api('reminder/desktop', { enabled }); }
      catch (error) { element.checked = !enabled; throw error; }
      finally { element.disabled = false; }
      return;
    }
    if (act === 'context-budget') {
      if (conversation.importing()) toast(t('readingAttachment'));
      else await showContextBudget(conversation.payload);
      return;
    }
    if (act === 'usage-report') { await showUsageReport(); return; }
    if (act === 'provider-account') { showProviderAccount(); return; }
    if (act === 'open') {
      if (getBoot().nativePicker) await chooseProject(undefined, true);
      else dialogProject();
      return;
    }
    if (act === 'project-pick') { await chooseProject(undefined, true, value, element); return; }
    if (act === 'project-existing') { await chooseProject(value, false, element?.parentElement?.dataset.returnTo, element); return; }
    if (act === 'history-search') { modal.close(); host.openHistorySearch(); return; }
    if (act === 'history-open') {
      const [session, message] = value.split('|');
      modal.close();
      await host.openHistoryMatch({session, message:message || null});
      return;
    }
    if (act === 'session-rename') { renameSession(); return; }
    if (act === 'session-local-archive') { showSessionArchive(); return; }
    if (act === 'session-export-archive') {
      const target=element?.closest<HTMLElement>('.session-removal')?.dataset.session;
      if(target&&host.view()?.session.id!==target)throw Error(err('session_contents_changed'));
      const unlock=holdRemovalActions(element);
      try { await downloadSessionArchive(value); }
      finally { unlock(); }
      return;
    }
    if (act === 'session-import-archive' && element instanceof HTMLButtonElement) {
      const current = guardDialogLoad();
      element.disabled = true;
      try {
        const [file] = await pickFile('.json,application/json');
        if (!file || !current()) return;
        const data = await uploadSessionArchive(file).catch(error => {
          if (current()) throw error;
        });
        if (!data || !current()) return;
        modal.close();
        await host.reload(data.id);
        if (host.view()?.session.id === data.id) toast(t('sessionImported'));
      } finally { element.disabled = false; }
      return;
    }
    if (act === 'session-pin') {
      const session = getView().session;
      await api('session/metadata', { session: session.id, action: 'pin', pinned: !session.pinned });
      if (!host.loading() && host.view()?.session.id === session.id) await host.reload(session.id);
      if (modal.open && element?.isConnected) modal.close();
      return;
    }
    if (act === 'confirm-clear' || act === 'confirm-delete') {
      await confirmRemoval(act==='confirm-clear'?'clear':'delete',()=>Boolean(
        conversation.draft()||conversation.todoDraft()||conversation.attachments().length||conversation.failure()));
      return;
    }
    if (act === 'do-clear' || act === 'do-delete') {
      if (host.view()?.session.id !== value) return;
      const expectedRevision=element?.closest<HTMLElement>('.session-removal')?.dataset.revision;
      if(!expectedRevision)throw Error(err('session_contents_changed'));
      const forget=act==='do-clear'?conversation.prepareClear(value):()=>conversation.discardDraft(value);
      const button = element instanceof HTMLButtonElement ? element : undefined;
      const unlock=holdRemovalActions(element);
      const finish=act==='do-delete'?conversation.beginDeletion(value):undefined;
      try {
        await api('session/' + act.slice(3), { session: value,expectedRevision });
        forget();
        if (modal.open && button?.isConnected) modal.close();
        if (host.view()?.session.id === value && !host.loading()) {
          await host.reload(act === 'do-clear' ? value : '');
        }
      } finally {
        finish?.();
        unlock();
      }
      return;
    }
    if (act === 'pet-preview') { previewPetAction(value); return; }
    if (act === 'companion') { showCompanion(); return; }
    if (act === 'companion-action') { companionAction(value); return; }
    if (act === 'un-task') { conversation.clearTask(); return; }
    if (act.startsWith('plugin-') || act.startsWith('claw-') || act.startsWith('mcp-') || act === 'theme-example') {
      await plugins.action(act, value, element);
    } else await preferences.action(act, value, element);
  }

  async function submit(form: HTMLFormElement, submitter: HTMLElement | null) {
    const formId = form.getAttribute('id') || '';
    const data = new FormData(form);
    if (formId === 'file-merge') { await reviews.merge(form); return; }
    if (formId === 'add-task' || formId === 'edit-task') { await tasks.save(form, data); return; }
    if (formId === 'reminder-form') { await saveReminder(form, data); return; }
    if (formId === 'schedule-form') { await saveSchedule(form, data); return; }
    if (formId === 'project-form') { await chooseProject(String(data.get('root')), false, form.dataset.returnTo, form); return; }
    if (formId === 'rename-session') {
      const session = form.dataset.session, title=String(data.get('title')??'');
      if(!session || session!==host.view()?.session.id)return;
      await api('session/metadata', { session, action: 'rename', title, expectedTitle:JSON.parse(form.dataset.original!) });
      if (modal.open && form.isConnected) {
        if(new FormData(form).get('title')===title)modal.close();
        else form.dataset.original=JSON.stringify(title.trim());
      }
      if (!host.loading() && host.view()?.session.id === session) await host.reload(session);
      return;
    }
    if (formId.startsWith('plugin-') || formId.startsWith('claw-') || formId.startsWith('mcp-')) await plugins.submit(form, data, submitter);
    else await preferences.submit(form, data, submitter);
  }

  const showError = (error: unknown) => {
    if (!signal.aborted) modalError(error instanceof Error ? error.message : t('error'));
  };
  const inWorkspace = (work: () => Promise<void>) => {
    const target = core, project = projectId;
    return work().catch(error => { if (core === target && projectId === project) showError(error); });
  };
  const run = (act: string, value = '', element?: HTMLElement) => inWorkspace(() => action(act, value, element));
  document.addEventListener('toggle', event => {
    const details = event.target;
    if (details instanceof HTMLDetailsElement && details.open && details.classList.contains('file-review')) {
      const edits = host.view()?.edits;
      if (edits) loadFileReview(details, edits);
    }
  }, { capture: true, signal });
  document.addEventListener('click', event => {
    const el = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-act]') : null;
    if (el?.dataset.act && !el.matches('input[type=checkbox]')) void run(el.dataset.act, el.dataset.v, el);
  }, { signal });
  document.addEventListener('change', event => {
    const el = event.target;
    if (el instanceof HTMLSelectElement && el.id === 'model-service') selectModelService(el.value);
    else if (el instanceof HTMLSelectElement && el.id === 'pet-frequency') void run('personal-pet-frequency', el.value, el);
    else if (el instanceof HTMLSelectElement && el.id === 'pet-source') void run('personal-pet-source', el.value, el);
    else if (el instanceof HTMLSelectElement && el.id === 'service-model') selectServiceModel(el.value);
    else if (el instanceof HTMLSelectElement && el.id === 'context-preset') {
      const input = document.querySelector<HTMLInputElement>('#context-window');
      if (input && el.value) input.value = el.value;
    } else if (el instanceof HTMLSelectElement && el.id === 'provider-kind') {
      if (el.form) updateModelEfforts(el.form);
    } else if (el instanceof HTMLInputElement && el.type === 'checkbox' && el.dataset.act) {
      void run(el.dataset.act, el.dataset.v, el);
    }
  }, { signal });
  document.addEventListener('invalid', event => {
    if (event.target instanceof Element) revealForFocus(event.target);
  }, { capture: true, signal });
  document.addEventListener('input', event => {
    const el = event.target;
    if (!(el instanceof HTMLInputElement)) return;
    if (el.form?.matches('#model-form') && (el.name === 'model' || el.name === 'base')) updateModelEfforts(el.form);
    if (el.id === 'plugin-catalog-query') filterPluginCatalog(el.value);
    if (el.id === 'plugin-local-query') filterLocalPlugins(el.value);
    if (el.type === 'color' && el.form?.id === 'plugin-customization-form') {
      const use = el.form.elements.namedItem('use.' + el.name);
      if (use instanceof HTMLInputElement) use.checked = true;
    }
    if (el.id === 'context-window') {
      const presets = document.querySelector<HTMLSelectElement>('#context-preset');
      if (presets) {
        presets.value = el.value;
        if (presets.selectedIndex === -1) presets.value = '';
      }
    }
  }, { signal });
  const submitting = new WeakSet<HTMLFormElement>();
  document.addEventListener('submit', event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || (!modal.contains(form) && form.getAttribute('id') !== 'add-task')) return;
    event.preventDefault();
    if (submitting.has(form)) return;
    submitting.add(form);
    void inWorkspace(() => submit(form, event.submitter)).finally(() => submitting.delete(form));
  }, { signal });
  modal.addEventListener('click', event => { if (clickedBackdrop(modal, event)) modal.close(); }, { signal });

  const timer = window.setInterval(() => void refreshHistory(), 1800);
  void checkReminders().catch(() => {});
  return {
    run,
    cancelHistory,
    dispose() {
      cancelHistory();
      listener.abort();
      window.clearInterval(timer);
      disconnect();
    },
  };
}
