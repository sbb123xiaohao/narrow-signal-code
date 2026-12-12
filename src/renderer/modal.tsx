import { createEffect, onCleanup } from 'solid-js';
import type { JSX } from 'solid-js';
import { activeDialog, clickedBackdrop, showDialog } from '../web/modal-focus.js';

export function Modal(props: {
  open: boolean;
  close(): void;
  class: string;
  titleId?: string;
  label?: string;
  children: JSX.Element;
}) {
  let element!: HTMLDialogElement;
  createEffect(() => {
    if (props.open) {
      showDialog(element);
      queueMicrotask(() => {
        if (activeDialog() === element)
          element.querySelector<HTMLElement>('[autofocus]')?.focus({ preventScroll: true });
      });
    } else if (element.open) element.close();
  });
  onCleanup(() => element.close());
  return (
    <dialog
      ref={element}
      class={'feature-dialog ' + props.class}
      aria-labelledby={props.titleId}
      aria-label={props.label}
      onCancel={(event) => {
        event.preventDefault();
        props.close();
      }}
      onClick={(event) => {
        if (clickedBackdrop(event.currentTarget, event)) props.close();
      }}
    >
      {props.children}
    </dialog>
  );
}
