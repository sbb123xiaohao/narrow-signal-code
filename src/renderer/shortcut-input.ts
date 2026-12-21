import { shortcutActions, shortcutIds, shortcutKey } from '../shared/shortcuts.js';
import type { ShortcutId } from '../shared/shortcuts.js';
import { activeDialog, keepTabInDialog } from '../web/modal-focus.js';

let composingTarget: EventTarget | undefined;
let finishedComposition: { target: EventTarget; time: number } | undefined;

export function watchShortcutComposition() {
  const listeners = new AbortController();
  const { signal } = listeners;
  const clear = () => { composingTarget = undefined; finishedComposition = undefined; };
  document.addEventListener('compositionstart', event => {
    finishedComposition = undefined;
    composingTarget = event.composedPath()[0];
  }, { signal, capture: true });
  document.addEventListener('compositionend', event => {
    composingTarget = undefined;
    finishedComposition = { target: event.composedPath()[0], time: event.timeStamp };
  }, { signal, capture: true });
  document.addEventListener('focusout', event => {
    if (event.composedPath()[0] === composingTarget) clear();
  }, { signal, capture: true });
  window.addEventListener('blur', clear, { signal });
  return () => { listeners.abort(); clear(); };
}

export function shortcutIsComposing(event: KeyboardEvent) {
  const target = event.composedPath()[0] ?? event.target;
  // Some input methods mark the confirmation key as 229 or end composition before it reaches the page.
  if (event.isComposing || event.keyCode === 229 || event.key === 'Process' || event.key === 'Dead' ||
      (composingTarget && composingTarget === target)) return true;
  return Boolean(finishedComposition && finishedComposition.target === target &&
    (event.key === 'Enter' || event.key === 'Escape') &&
    event.timeStamp >= finishedComposition.time && event.timeStamp - finishedComposition.time < 32);
}

export function shortcutFromEvent(event: KeyboardEvent) {
  if (event.getModifierState('AltGraph')) return null;
  const key = shortcutKey(event.key);
  if (!key) return null;
  return [
    event.ctrlKey && 'Control',
    event.altKey && 'Alt',
    event.shiftKey && 'Shift',
    event.metaKey && 'Meta',
    key,
  ].filter(Boolean).join('+');
}

type Command = {
  enabled: () => boolean;
  run: () => void;
};

// These popovers contain a mix of buttons and native form controls. Keep Tab
// and native selection behavior, and add arrow navigation to the visible items.
function navigatePopover(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  const target = event.composedPath()[0];
  if (!(target instanceof HTMLElement)) return false;
  const key = event.key;
  const trigger = target.closest<HTMLButtonElement>('button[popovertarget]');
  const panel = trigger?.popoverTargetElement ?? target.closest('[popover]:popover-open');
  if (!(panel instanceof HTMLElement) || !panel.matches('.session-action-menu,.workspace-tools,.compose-options')) return false;
  const open = panel.matches(':popover-open');
  if (open && key === 'Escape') {
    event.preventDefault();
    panel.hidePopover();
    document.querySelector<HTMLButtonElement>('button[popovertarget="' + CSS.escape(panel.id) + '"]')?.focus();
    return true;
  }
  if (target.matches('select,textarea,input:not([type=checkbox])')) return false;
  if (trigger && (key === 'Enter' || key === ' ')) {
    event.preventDefault();
    if (event.repeat) return true;
    trigger.click();
    if (open) return true;
  } else if (key === 'ArrowDown' || key === 'ArrowUp' || (open && (key === 'Home' || key === 'End'))) {
    event.preventDefault();
    if (!open) trigger?.click();
  } else return false;
  const items = [...panel.querySelectorAll<HTMLElement>('button:enabled, input[type=checkbox]:enabled, summary, select:enabled')]
    .filter(item => item.checkVisibility({visibilityProperty:true}) && !item.closest('[inert]'));
  const index = items.indexOf(target);
  const last = items.length - 1;
  const next = key === 'End' ? last : key === 'Home' ? 0 : key === 'ArrowUp' ?
    (index <= 0 ? last : index - 1) : (index >= last ? 0 : index + 1);
  items[next]?.focus();
  return true;
}

export function shortcutKeyHandler(binding: (id: ShortcutId) => string | null, handlers: Record<ShortcutId, Command>) {
  return (event: KeyboardEvent) => {
    if (event.defaultPrevented || shortcutIsComposing(event)) return;
    const dialog = activeDialog();
    if (dialog) {
      if (event.repeat && event.key === 'Escape') event.preventDefault();
      else keepTabInDialog(event, dialog);
      return;
    }
    if (!document.hasFocus() || document.visibilityState === 'hidden' || navigatePopover(event) || event.repeat) return;
    const shortcut = shortcutFromEvent(event);
    if (!shortcut) return;
    const target = event.composedPath()[0];
    const composer = target instanceof HTMLTextAreaElement &&
      target.id === 'prompt' && document.activeElement === target;
    const editor = target instanceof HTMLElement && (target.isContentEditable ||
      Boolean(target.closest('input, textarea, select, [role="textbox"], [role="combobox"]')));

    for (const id of shortcutIds) {
      if (binding(id) !== shortcut || !handlers[id].enabled()) continue;
      const scope = shortcutActions[id].scope;
      if (scope === 'composer' && !composer) continue;
      if (scope === 'workspace' && editor) continue;
      if (scope === 'workspaceOrComposer' && editor && !composer) continue;
      event.preventDefault();
      handlers[id].run();
      return;
    }
  };
}
