import type { PetAnimation, PetPose } from './pet-animation.js';
import type { PetFrequency } from './pet-activity.js';
import type { CustomPet } from './customization.js';

// Only declarative companion artwork is shared. Project tools and UI scripts stay scoped.
export interface PetCatalog {
  choices: {key: string; name: string}[];
  selected?: {key: string; pet?: CustomPet; image?: string};
}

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
