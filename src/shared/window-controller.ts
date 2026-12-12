import type { DesktopPetAppearance } from './desktop-pet.js';

export type WindowCommand = 'minimize' | 'maximize' | 'close' | 'fullscreen';
export interface WindowState { maximized: boolean; fullscreen: boolean; minimized: boolean; focused: boolean }
export interface WindowController {
  platform: string;
  safeMode: boolean;
  command(command: WindowCommand): void;
  observe(callback: (state: WindowState)=>void): ()=>void;
  appearance(color: string, height: number): void;
  introFullscreen?(active: boolean): void;
  desktopPetVisible?(visible?: boolean): Promise<boolean>;
  desktopPetAppearance?(appearance: DesktopPetAppearance): void;
  observeDesktopPet?(callback: (visible: boolean) => void): () => void;
  observePetTouch?(callback: (gesture: string) => void): () => void;
  observeCompanionChat?(callback: () => void): () => void;
}
declare global { interface Window { nuvoraWindow?: WindowController } }
