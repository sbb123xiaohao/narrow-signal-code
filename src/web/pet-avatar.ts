import { petHead } from './pet-touch.js';
import { isGesture, petStates, type PetAnimation, type PetMotion, type PetPose } from '../shared/pet-animation.js';

interface Avatar extends PetAnimation {
  state: PetPose;
  patLabel: string;
  activeIdle?: boolean;
  color?: string;
  motion: boolean;
  url?: string;
}

const defaults: Record<PetPose, PetMotion> = {
  idle: 'breathe', thinking: 'sway', done: 'bounce', error: 'shake', hello: 'wave', stretch: 'stretch', rest: 'sleep',
  pat: 'nuzzle', stroke: 'sway', hold: 'stretch',
};
let current: Avatar = {state: 'idle', patLabel: 'Pat', color: '#779078', motion: true};

class SignalPet extends HTMLElement {
  static observedAttributes = ['data-preview'];
  private readonly frame = document.createElement('span');
  private readonly face = document.createElement('span');
  private readonly image = new Image();
  private playback?: Animation;
  private head?: ReturnType<typeof petHead>;

  connectedCallback() {
    this.frame.className = 'signal-frame';
    this.face.className = 'signal-face';
    this.face.replaceChildren(document.createElement('i'), document.createElement('i'));
    this.image.alt = '';
    this.image.onerror = () => {
      this.playback?.cancel();
      this.frame.replaceChildren(this.face);
    };
    this.replaceChildren(this.frame);
    if (this.hasAttribute('interactive')) {
      this.head = petHead();
      this.append(this.head.button);
    }
    this.render();
  }
  disconnectedCallback() { this.playback?.cancel(); this.head?.reset(); }
  attributeChangedCallback() { if (this.isConnected) this.render(); }

  render() {
    const {url, color, actions, sheet, motion} = current;
    const preview = this.dataset.preview as PetPose;
    const state = isGesture(preview) || petStates.includes(preview) ? preview : current.state;
    const reaction = isGesture(state) ? current.interactions?.[state] : undefined;
    const action = isGesture(state) ? reaction?.action : actions?.[state];
    if (this.head) {
      const {x,y,width,height} = current.head ?? {x:12, y:8, width:76, height:50};
      Object.assign(this.head.button.style, {left:x+'%', top:y+'%', width:width+'%', height:height+'%'});
      this.head.button.title = current.patLabel;
      this.head.button.setAttribute('aria-label', current.patLabel);
    }
    this.dataset.effect = isGesture(state) ? reaction?.effect ?? (state === 'stroke' ? 'spark' : 'heart') : 'none';
    this.toggleAttribute('data-look', !preview && !!current.activeIdle);
    this.toggleAttribute('data-still', !motion);
    const sequence = typeof action === 'object' ? action :
      typeof actions?.idle === 'object' ? actions.idle : undefined;
    const preset = typeof action === 'string' ? action : action ? 'still' : defaults[state];
    this.dataset.state = state;
    this.dataset.motion = motion ? preset : 'still';
    this.style.setProperty('--pet-color', color ?? '');
    this.playback?.cancel();
    if (!url) {
      this.image.removeAttribute('src');
      this.frame.replaceChildren(this.face);
      return;
    }
    if (this.image.src !== url) {
      this.image.src = url;
      this.frame.replaceChildren(this.image);
    }
    const image = this.image;
    if (!sheet || !sequence) {
      image.removeAttribute('style');
      return;
    }
    const {columns, rows} = sheet;
    const {frames, fps} = sequence;
    image.style.width = columns * 100 + '%';
    image.style.height = rows * 100 + '%';
    image.style.objectFit = 'fill';
    image.style.imageRendering = 'pixelated';
    const offset = (i: number) => 'translate(' + (-100 * (i % columns) / columns) + '%, ' +
      (-100 * Math.floor(i / columns) / rows) + '%)';
    image.style.transform = offset(frames[0]);
    if (motion && frames.length > 1) {
      // Hold each cell for exactly 1/fps seconds, including the last cell.
      const keys = [...frames, frames[0]].map(i => ({transform: offset(i), easing: 'steps(1, end)'}));
      this.playback = image.animate(keys, {duration: frames.length * 1000 / fps, iterations: Infinity});
    }
  }
}

customElements.define('signal-pet', SignalPet);

export function configureAvatar(avatar: Avatar) {
  current = avatar;
  for (const pet of document.querySelectorAll<SignalPet>('signal-pet')) pet.render();
}
