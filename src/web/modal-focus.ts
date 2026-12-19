let dialogs: HTMLDialogElement[] = [];

export function activeDialog() {
  dialogs = dialogs.filter((dialog) => dialog.isConnected && dialog.matches(':modal'));
  return dialogs.at(-1);
}

export function showDialog(dialog: HTMLDialogElement) {
  if (dialog.open) return;
  activeDialog();
  dialog.showModal();
  dialogs.push(dialog);
}

function tabStops(dialog: HTMLDialogElement) {
  const nodes = Array.from(
    dialog.querySelectorAll<HTMLElement>(
      'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable], audio[controls], video[controls]',
    ),
  ).filter((element) => {
    if (
      element.tabIndex < 0 ||
      element.matches(':disabled') ||
      element.closest('[inert]') ||
      !element.checkVisibility({ visibilityProperty: true })
    )
      return false;
    const collapsed = element.closest('details:not([open])');
    return !collapsed || collapsed.querySelector(':scope > summary')?.contains(element);
  });
  const rank = (element: HTMLElement) => element.tabIndex || Number.MAX_SAFE_INTEGER;
  const ordered = nodes.sort((a, b) => rank(a) - rank(b));
  return ordered.filter((element) => {
    if (!(element instanceof HTMLInputElement) || element.type !== 'radio' || !element.name) return true;
    const group = ordered.filter(
      (node): node is HTMLInputElement =>
        node instanceof HTMLInputElement &&
        node.type === 'radio' &&
        node.name === element.name &&
        node.form === element.form,
    );
    return element === (group.find((radio) => radio.checked) ?? group[0]);
  });
}

export function focusDialog(dialog: HTMLDialogElement) {
  (dialog.querySelector<HTMLElement>('[autofocus]') ?? tabStops(dialog)[0] ?? dialog).focus({ preventScroll: true });
}

// Search and native validation focus the result immediately. Reveal all
// ancestors at their final size so neither focus nor scrolling is clipped.
export function revealForFocus(field: Element) {
  let section = field.closest('details');
  while (section) {
    const current = section;
    current.setAttribute('data-reveal', '');
    current.open = true;
    requestAnimationFrame(() => current.removeAttribute('data-reveal'));
    section = current.parentElement?.closest('details') ?? null;
  }
}

export function keepTabInDialog(event: KeyboardEvent, dialog: HTMLDialogElement) {
  if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
  const stops = tabStops(dialog);
  const first = stops[0],
    last = stops.at(-1);
  const focused = document.activeElement;
  if (!first || !dialog.contains(focused) || focused === dialog || focused === (event.shiftKey ? first : last)) {
    event.preventDefault();
    (event.shiftKey ? (last ?? dialog) : (first ?? dialog)).focus();
  }
}

export function clickedBackdrop(dialog: HTMLDialogElement, event: MouseEvent) {
  if (event.target !== dialog) return false;
  const { left, top, right, bottom } = dialog.getBoundingClientRect();
  return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
}
