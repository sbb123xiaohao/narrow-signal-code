import { motionAllowed } from './appearance.js';

const running = new Set<Animation>();
let observing = false;
function observePreferences() {
  if (observing) return;
  observing = true;
  const finish = () => {
    if (motionAllowed()) return;
    for (const animation of running) {
      try { animation.finish(); } catch { animation.cancel(); }
    }
  };
  new MutationObserver(finish).observe(document.documentElement, {attributes:true,attributeFilter:['data-motion']});
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', finish);
}

/** Finite UI transitions finish immediately when either motion preference is disabled. */
export function playMotion(element: HTMLElement, frames: Keyframe[], duration: number, easing = 'cubic-bezier(.17,.77,.21,1)') {
  if (!motionAllowed() || typeof element.animate !== 'function') return undefined;
  observePreferences();
  const animation = element.animate(frames, {duration,easing,fill:'both'});
  running.add(animation);
  const clear = () => { running.delete(animation); animation.cancel(); };
  void animation.finished.then(clear, clear);
  return animation;
}
