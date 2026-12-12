import { onCleanup } from 'solid-js';

export function ResizeHandle(props: {
  label: string; value: () => number; change: (width: number) => unknown;
  min: number; max: number; storage: string; reverse?: boolean;
}) {
  let release: (() => void) | undefined;
  const update = (width: number) => {
    const value = Math.max(props.min, Math.min(props.max, Math.round(width)));
    props.change(value);
    localStorage.setItem('nuvora.' + props.storage, String(value));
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
      if (event.button !== 0) return;
      event.preventDefault(); release?.();
      const initial = props.value(), x = event.clientX;
      const move = (next: PointerEvent) => update(initial + (next.clientX - x) * (props.reverse ? -1 : 1));
      release = () => {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', end);
        document.removeEventListener('pointercancel', end);
        document.documentElement.classList.remove('resizing'); release = undefined;
      };
      const end = () => release?.();
      document.documentElement.classList.add('resizing');
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', end);
      document.addEventListener('pointercancel', end);
    }} />;
}
