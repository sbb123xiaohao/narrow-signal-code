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
  taskAdded(session: string, text: string): void;
  reload(id: string): Promise<void>;
}) {
  const { conversation } = host;
  const sessionId = () => host.view()!.session.id;
  const reload = async (id: string) => {
    if (host.view()?.session.id === id) await host.reload(id);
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
      if (current?.session.id !== session) return;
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
        !conversation.pluginIds().length &&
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
      const checked = target instanceof HTMLInputElement && target.checked;
      await api('task', { session, id, action, ...(action === 'toggle' ? { done: checked } : { enabled: checked }) });
      if (host.view()?.session.id === session && action === 'select' && conversation.taskId()) conversation.useTask(id);
      await reload(session);
    },
    async save(form: HTMLFormElement, data: FormData) {
      const session = sessionId(),
        edit = form.getAttribute('id') === 'edit-task';
      const text = data.get(edit ? 'text' : 'task');
      await api('task', { session, action: edit ? 'edit' : 'add', text, ...(edit ? { id: form.dataset.task } : {}) });
      if (!edit && typeof text === 'string') host.taskAdded(session, text);
      if (edit && modal.open && form.isConnected) modal.close();
      await reload(session);
    },
  };
}
