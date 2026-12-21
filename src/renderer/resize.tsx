import { viewPreferences } from '../web/view-preferences.js';
import { onCleanup } from 'solid-js';

export function ResizeHandle(props: {
  label: string; value: () => number; change: (width: number) => unknown;
  min: number; max: number; storage: string; reverse?: boolean;
}) {
  let release: (() => void) | undefined;
  const update = (width: number) => {
    const value = Math.max(props.min, Math.min(props.max, Math.round(width)));
    props.change(value);
    viewPreferences.setItem('nuvora.' + props.storage, String(value));
  };
  onCleanup(() => release?.());
  return <div class={'resize-handle' + (props.reverse ? ' resize-left' : '')} role="separator" tabindex={0}
    aria-label={props.label} aria-orientation="vertical" aria-valuemin={props.min} aria-valuemax={props.max} aria-valuenow={props.value()}
    onKeyDown={event => {
      const sign = props.reverse ? -1 : 1;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault(); update(props.value() + (event.key === 'ArrowRight' ? 12 : -12) * sign);
      }
      if (event.key === 'Home') { event.preventDefault(); update(props.min); }
      if (event.key === 'End') { event.preventDefault(); update(props.max); }
    }} onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.preventDefault(); release?.();
      const handle = event.currentTarget, pointer = event.pointerId;
      const initial = props.value(), x = event.clientX;
      handle.setPointerCapture(pointer);
      const drag = new AbortController();
      const options = { signal: drag.signal };
      const move = (next: PointerEvent) => {
        if (next.pointerId === pointer) update(initial + (next.clientX - x) * (props.reverse ? -1 : 1));
      };
      const end = (next: PointerEvent) => {
        if (next.pointerId === pointer) release?.();
      };
      release = () => {
        drag.abort();
        if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
        document.documentElement.classList.remove('resizing'); release = undefined;
      };
      document.documentElement.classList.add('resizing');
      handle.addEventListener('pointermove', move, options);
      handle.addEventListener('pointerup', end, options);
      handle.addEventListener('pointercancel', end, options);
      handle.addEventListener('lostpointercapture', end, options);
      window.addEventListener('blur', release, options);
    }} />;
}
