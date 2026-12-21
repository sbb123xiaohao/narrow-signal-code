import { ArrowDown } from 'lucide-solid';
import { createEffect, createSignal, on, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { useComponentStyle } from './component-widgets.js';

export function Transcript(props: {
  empty: boolean;
  session?: string;
  busy: boolean;
  latest: string;
  copy(text:string):void;
  children: JSX.Element;
}) {
  let scroll!: HTMLDivElement;
  let content!: HTMLDivElement;
  const style = useComponentStyle();
  const [detached, setDetached] = createSignal(false);
  const distance = () => scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop;
  let lastTop = 0;
  function latest() {
    setDetached(false);
    if (distance() > 1) scroll.scrollTop = scroll.scrollHeight;
    lastTop = scroll.scrollTop;
  }
  function moved() {
    const top = scroll.scrollTop;
    // A scroll event queued by latest() can arrive after a reflow but
    // before ResizeObserver. Only an upward move can opt out of following.
    if (detached() || top < lastTop) setDetached(distance() > 36);
    lastTop = top;
  }
  onMount(() => {
    // Growing the editor and reflowing a finished reply can both move the
    // bottom. Respect an upward scroll even before its scroll event arrives.
    const observer = new ResizeObserver(() => {
      if (!detached() && scroll.scrollTop >= lastTop - 1) latest();
      else moved();
    });
    observer.observe(scroll);
    observer.observe(content);
    onCleanup(() => observer.disconnect());
  });
  createEffect(on([() => props.session, () => props.busy], ([session, busy], last) => {
    if (!last || session !== last[0] || (busy && !last[1]) || !detached()) latest();
  }));
  return <div class="transcript">
    <div class="message-scroll" style={style('messages')} classList={{'message-scroll-empty':props.empty}}
      ref={scroll} tabindex={-1} onScroll={moved}>
      <div class="transcript-body" ref={content} onClick={event => {
        const code = event.target.closest('.code-copy')?.closest('.code-block')?.querySelector('pre > code');
        if (code?.textContent) props.copy(code.textContent);
      }}>{props.children}</div>
    </div>
    <Show when={!props.empty && detached()}>
      <button class="jump-latest" type="button" title={props.latest} aria-label={props.latest}
        onClick={event => {
          if (event.detail === 0) scroll.focus({preventScroll:true});
          latest();
        }}>
        <ArrowDown size={16} aria-hidden="true" />
        <Show when={props.busy}><span>{props.latest}</span></Show>
      </button>
    </Show>
  </div>;
}
