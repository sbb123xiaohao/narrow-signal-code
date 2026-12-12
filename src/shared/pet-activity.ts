import { petStates, type PetAnimation, type PetGesture, type PetPose, type PetState } from './pet-animation.js';

export const petFrequencies = ['occasionally','rarely','off'] as const;
export type PetFrequency = typeof petFrequencies[number];
export function petFrequency(value: string): PetFrequency {
  return petFrequencies.find(option => value === option) ?? 'occasionally';
}

export function ambientDelay(frequency: PetFrequency) {
  if (frequency === 'off') return 0;
  const [low, high] = frequency === 'rarely' ? [5, 10] : [2, 5];
  return Math.round((low + Math.random() * (high - low)) * 60_000);
}

// One owner at a time: the workbench, or the detached desktop pet after the workbench closes.
export function petActivity(changed: () => void) {
  let profile: PetAnimation = {};
  let frequency: PetFrequency = 'off';
  let ambient: ReturnType<typeof setTimeout> | undefined, reset: ReturnType<typeof setTimeout> | undefined;
  let remaining: PetState[] = [], last: PetState | undefined;
  let temporary: PetPose | undefined, message = '', resting = false, thinking = false;
  let cooldown: Partial<Record<PetGesture, number>> = {};
  let source = '';
  function cancel() {
    clearTimeout(ambient);
    clearTimeout(reset);
    temporary = undefined;
    message = '';
  }
  function schedule() {
    clearTimeout(ambient);
    if (resting || thinking || temporary || frequency === 'off') return;
    ambient = setTimeout(() => {
      if (!remaining.length) remaining = [...petStates];
      const choices = remaining.filter(state => state !== last);
      const state = choices[Math.floor(Math.random() * choices.length)];
      remaining.splice(remaining.indexOf(state), 1);
      last = state;
      const action = profile.actions?.[state];
      const cycle = typeof action === 'object' ? 1000 * action.frames.length / action.fps : 0;
      play(state, Math.min(8000, Math.max(state === 'rest' ? 5500 : 2500, cycle)));
    }, ambientDelay(frequency));
  }
  function play(pose?: PetPose, duration = 1800, caption = '') {
    cancel();
    temporary = pose;
    message = caption;
    if (pose) reset = setTimeout(() => play(), duration);
    else schedule();
    changed();
  }
  return {
    get state(): PetPose { return temporary ?? (resting ? 'rest' : thinking ? 'thinking' : 'idle'); },
    get activeIdle() { return temporary === 'idle'; },
    get resting() { return resting; },
    get message() { return message; },
    configure(next: PetAnimation, key: string, pace: PetFrequency, asleep = false) {
      profile = next;
      if (source !== key) {
        cancel();
        source = key;
        remaining = [];
        cooldown = {};
        resting = asleep;
      } else if (frequency === pace) return;
      else if (pace === 'off') cancel();
      frequency = pace;
      schedule();
    },
    interact(gesture: PetGesture) {
      const now = Date.now();
      if (now < (cooldown[gesture] ?? 0)) return;
      const reaction = profile.interactions?.[gesture];
      cooldown[gesture] = now + (reaction?.cooldownMs ?? 1500);
      const messages = reaction?.messages;
      const caption = messages?.[Math.floor(Math.random() * messages.length)];
      const sequence = reaction?.action;
      const cycle = typeof sequence === 'object' ? 1000 * sequence.frames.length / sequence.fps : 0;
      resting = false;
      play(gesture, reaction?.durationMs ?? Math.min(8000, Math.max(cycle, 2000)), caption);
    },
    manual(action: 'rest' | 'stretch' | 'hello') {
      resting = action === 'rest' && !resting;
      const sequence = profile.actions?.[action];
      const cycle = typeof sequence === 'object' ? 1000 * sequence.frames.length / sequence.fps : 0;
      play(action === 'rest' ? undefined : action, Math.max(cycle, 1800));
    },
    generation(state: 'idle' | 'thinking' | 'done' | 'error') {
      thinking = state === 'thinking';
      if (!resting) play(state === 'done' || state === 'error' ? state : undefined);
    },
    dispose: cancel,
  };
}
