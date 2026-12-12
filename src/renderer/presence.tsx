import { Show, createEffect, createSignal, onCleanup, untrack } from 'solid-js';
import type { JSX } from 'solid-js';
import { playMotion } from '../web/motion.js';
import { motionAllowed } from '../web/appearance.js';

type Kind = 'panel' | 'toast';
const motion = {
  panel: { offset:'translateX(34px)', enter:310, exit:205 },
  toast: { offset:'translateY(12px) scale(.98)', enter:300, exit:175 },
};
export function Presence(props: {when: boolean; kind: Kind; motionKey?: unknown; children: JSX.Element}) {
  const [mounted, setMounted] = createSignal(false);
  const [phase, setPhase] = createSignal('entering');
  let element: HTMLDivElement | undefined;
  let frame = 0, generation = 0, lastKey: unknown;
  let previousFocus: HTMLElement | undefined;
  let animations: Animation[] = [];
  const stop = () => { cancelAnimationFrame(frame); for (const animation of animations) animation.cancel(); animations = []; };
  const finish = (opening: boolean, ticket: number) => {
    if (generation !== ticket || props.when !== opening) return;
    if (opening) setPhase('open');
    else {
      const restore = element?.contains(document.activeElement) || document.activeElement === document.body;
      setMounted(false);
      if (restore && previousFocus?.isConnected && !document.querySelector('dialog[open]')) previousFocus.focus({preventScroll:true});
    }
  };
  function transition(opening: boolean, fresh: boolean, ticket: number) {
    if (!element || generation !== ticket) return;
    const selector = props.kind === 'panel' ? '.context-panel' : '.toast';
    const surface = element.querySelector<HTMLElement>(selector);
    const backdrop = element.querySelector<HTMLElement>('.panel-scrim');
    const targets = [surface, backdrop].filter((node): node is HTMLElement => Boolean(node));
    const before = targets.map(node => ({opacity:getComputedStyle(node).opacity,transform:getComputedStyle(node).transform}));
    stop();
    element.inert = !opening;
    setPhase(opening ? 'entering' : 'leaving');
    if (!motionAllowed()) { finish(opening,ticket); return; }
    const timing = motion[props.kind];
    animations = targets.map((node,index) => {
      const shift = node === backdrop ? 'none' : timing.offset;
      const hidden = {opacity:0,transform:shift};
      const visible = {opacity:1,transform:'none'};
      return playMotion(node, opening ? [fresh ? hidden : before[index],visible] : [before[index],hidden],
        opening ? timing.enter : timing.exit, opening ? 'cubic-bezier(.22,.9,.28,1.05)' : 'cubic-bezier(.42,0,.68,.52)');
    }).filter((animation): animation is Animation => Boolean(animation));
    void Promise.allSettled(animations.map(animation=>animation.finished)).then(()=>finish(opening,ticket));
  }
  createEffect(() => {
    const opening = props.when, key = props.motionKey;
    const ticket = ++generation;
    const exists = untrack(mounted);
    if (opening && exists && untrack(phase) === 'open') {
      if (lastKey !== key) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          const content = element?.querySelector<HTMLElement>('.panel-content');
          if (content && generation === ticket) playMotion(content,[{opacity:0,transform:'translateY(8px)'},{opacity:1,transform:'none'}],240);
        });
      }
      lastKey = key;
      return;
    }
    lastKey = key;
    if (opening) {
      if (!exists) previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
      setPhase('entering');
      if(element)element.inert=false;
      setMounted(true);
      stop();
      frame = requestAnimationFrame(()=>transition(true,!exists,ticket));
    } else if (exists) {
      cancelAnimationFrame(frame);
      if (!element) setMounted(false);
      else transition(false,false,ticket);
    }
  });
  onCleanup(() => { ++generation; stop(); });
  return <Show when={mounted()}><div ref={element} class="motion-presence" data-motion-kind={props.kind} data-state={phase()} aria-hidden={phase()==='leaving'}>{props.children}</div></Show>;
}
