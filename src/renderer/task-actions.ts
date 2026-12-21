import type { SessionView } from '../shared/contracts.js';
import { err, t } from '../web/i18n.js';
import { activeDialog } from '../web/modal-focus.js';
import { taskEditor } from '../web/tasks.js';
import { api, modal, toast } from '../web/ui.js';
import type { Conversation } from './conversation.js';

export function createTaskActions(host: {
  view(): SessionView | undefined;
  conversation: Conversation;
  send(): Promise<void>;
  loading(): boolean;
}) {
  const { conversation } = host;
  const sessionId = () => host.view()!.session.id;
  const reload = async (id: string) => {
    if (!host.loading() && host.view()?.session.id === id) await conversation.reload(id);
  };
  const focusComposer = () => document.getElementById('prompt')?.focus();

  async function run(id: string) {
    conversation.useTask(id);
    if (conversation.draft().trim()) {
      toast(t('taskDraftKept'));
      focusComposer();
    } else await host.send();
  }

  async function review(id: string, decision: 'accept' | 'retry', element?: HTMLElement) {
    const session = sessionId();
    const reviewRun = host.view()?.taskRuns.find((run) => run.id === id);
    if (!reviewRun?.task) throw Error(err('task_changed'));
    const button = element instanceof HTMLButtonElement ? element : undefined;
    if (button) button.disabled = true;
    try {
      const response = await api<{ next: string | null; auto: boolean }>('task/review', {
        session,
        id,
        action: decision,
      });
      if (decision === 'retry' && modal.open && button?.isConnected) modal.close();
      await reload(session);
      const current = host.view();
      if (host.loading() || current?.session.id !== session) return;
      if (decision === 'retry') {
        conversation.useTask(reviewRun.task);
        focusComposer();
      } else if (
        response.next &&
        response.auto &&
        current.session.task_auto &&
        !conversation.busy() &&
        !activeDialog() &&
        !conversation.draft().trim() &&
        !conversation.attachments().length &&
        !conversation.skillIds().length &&
        !conversation.taskId()
      ) {
        await run(response.next);
      }
    } finally {
      if (button) button.disabled = false;
    }
  }

  return {
    run,
    review,
    openEditor(id: string) {
      const task = host.view()?.tasks.find((task) => task.id === id);
      if (!task) throw Error(err('task_missing'));
      taskEditor(task);
    },
    async update(action: string, id: string, target?: HTMLElement) {
      const session = sessionId();
      const input = target instanceof HTMLInputElement ? target : undefined;
      const control = target instanceof HTMLButtonElement ? target : input;
      if (control?.disabled) return;
      const checked = input?.checked ?? false;
      if (control) control.disabled = true;
      try {
        const previous=target?.closest<HTMLElement>('.todo-entry')?.dataset.revision;
        await api('task', { session, id, action, expectedRevision:previous===undefined?undefined:Number(previous),
          ...(action === 'toggle' ? { done: checked } : { enabled: checked }) });
      } catch (error) {
        if (input?.isConnected && host.view()?.session.id === session) input.checked = !checked;
        throw error;
      } finally {
        if (control?.isConnected) control.disabled = false;
      }
      if (!host.loading() && host.view()?.session.id === session && action === 'select' && conversation.taskId()) conversation.useTask(id);
      await reload(session);
    },
    async save(form: HTMLFormElement, data: FormData) {
      const session = sessionId(),
        edit = form.getAttribute('id') === 'edit-task';
      const text = data.get(edit ? 'text' : 'task');
      const save = form.querySelector<HTMLButtonElement>('button[type=submit], button.primary');
      if (save) save.disabled = true;
      try {
        const result=await api<{revision?:number}>('task', { session, action: edit ? 'edit' : 'add', text,
          ...(edit ? { id: form.dataset.task,expectedRevision:Number(form.dataset.revision) } : {}) });
        if (!edit && typeof text === 'string') conversation.taskAdded(session, text);
        if (edit && modal.open && form.isConnected) {
          if(new FormData(form).get('text')===text)modal.close();
          else if(result.revision!==undefined)form.dataset.revision=String(result.revision);
        }
        await reload(session);
      } finally {
        if (save?.isConnected) save.disabled = false;
      }
    },
  };
}
