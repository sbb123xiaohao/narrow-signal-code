import type { PetAnimation, PetPose } from './pet-animation.js';
import type { PetFrequency } from './pet-activity.js';

export interface DesktopPetAppearance extends PetAnimation {
  state: PetPose;
  frequency: PetFrequency;
  resting: boolean;
  activeIdle: boolean;
  patLabel: string;
  message: string;
  name: string;
  chat: string;
  hide: string;
  quit: string;
  color: string;
  size: number;
  motion: boolean;
  image?: {type: string; bytes: ArrayBuffer};
}
