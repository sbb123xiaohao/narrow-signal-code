import { editReviewKey, type SessionView } from '../shared/contracts.js';
import { applyMerge, lockMerge, showMerge } from '../web/file-merge.js';
import { api, modal } from '../web/ui.js';

export function createReviewActions(host: {
  view(): SessionView | undefined;
  reload(id?: string): Promise<void>;
  revision(): number;
}) {
  return {
    async decide(action: string, id: string, element?: HTMLElement) {
      if (action === 'edit-merge') {
        await showMerge(id, element?.closest('form'));
        return;
      }
      if (action === 'edit-recover') {
        try {
          await api('edit/recover', {});
        } finally {
          await host.reload();
        }
        return;
      }
      const view = host.view();
      if (!view) return;
      const session = view.session.id;
      const revision = host.revision();
      const current = () => host.revision() === revision && host.view()?.session.id === session;
      if (action.startsWith('edit-')) {
        await api('edit', { session, id, action: action.slice(5) });
        if (current()) await host.reload(session);
        return;
      }

      const decision = action.slice(6);
      const status = decision === 'undo' ? 'applied' : 'pending';
      const edits = view.edits.filter(edit => editReviewKey(edit) === id && edit.status === status);
      const message = edits[0]?.message;
      if (!message) return;
      const button = element instanceof HTMLButtonElement ? element : undefined;
      if (button) button.disabled = true;
      try {
        await api('edit/batch', { session, id: message, action: decision, edits: edits.map(edit => edit.id) });
      } catch (error) {
        // Refresh decisions after a conflict or a review in another window.
        if (current()) await host.reload(session).catch(() => {});
        throw error;
      } finally {
        if (button) button.disabled = false;
      }
      if (current()) await host.reload(session);
    },
    async merge(form: HTMLFormElement) {
      const session = host.view()?.session.id;
      const button = form.querySelector<HTMLButtonElement>('#merge-apply');
      if (!session || !button || button.disabled) return;
      const unlock = lockMerge(form);
      try {
        await applyMerge(form);
        if (modal.open && form.isConnected) modal.close();
        if (host.view()?.session.id === session) await host.reload(session);
      } finally {
        unlock();
      }
    },
  };
}
