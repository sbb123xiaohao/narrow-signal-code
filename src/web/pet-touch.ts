import type { PetGesture } from '../shared/pet-animation.js';

// Native button activation also covers Enter, Space and assistive technologies.
export function petHead() {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'signal-head';
  let gesture: {pointer: number; x: number; y: number; distance: number; fired: boolean} | undefined;
  let timer: number | undefined;
  function emit(detail: PetGesture) {
    button.dispatchEvent(new CustomEvent('pet-touch', {bubbles: true, detail}));
  }
  function reset() {
    window.clearTimeout(timer);
    gesture = undefined;
  }
  button.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    button.setPointerCapture(event.pointerId);
    gesture = {pointer:event.pointerId, x:event.clientX, y:event.clientY, distance:0, fired:false};
    timer = window.setTimeout(() => {
      if (gesture && !gesture.fired) {
        gesture.fired = true;
        emit('hold');
      }
    }, 650);
  };
  button.onpointermove = event => {
    if (!gesture || gesture.pointer !== event.pointerId || gesture.fired) return;
    gesture.distance += Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y);
    gesture.x = event.clientX;
    gesture.y = event.clientY;
    if (gesture.distance >= Math.max(12, button.offsetWidth * .24)) {
      gesture.fired = true;
      emit('stroke');
    }
  };
  button.onpointerup = event => {
    if (event.pointerId !== gesture?.pointer) return;
    if (!gesture.fired) emit('pat');
    reset();
  };
  button.onpointercancel = button.onlostpointercapture = reset;
  button.onclick = event => { if (event.detail === 0) emit('pat'); };
  return {button, reset};
}
