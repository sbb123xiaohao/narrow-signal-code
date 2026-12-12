export const petStates = ['idle', 'thinking', 'done', 'error', 'hello', 'stretch', 'rest'] as const;
export const petGestures = ['pat', 'stroke', 'hold'] as const;
export type PetGesture = typeof petGestures[number];
export type PetState = typeof petStates[number];
export type PetPose = PetState | PetGesture;
export const isGesture = (name: unknown): name is PetGesture => petGestures.some(key => key === name);
const presets = ['breathe', 'sway', 'bounce', 'shake', 'wave', 'stretch', 'sleep', 'still', 'nuzzle'] as const;
export type PetMotion = typeof presets[number];
export type PetAction = PetMotion | { frames: number[]; fps: number };
export interface PetReaction {
  action?: PetAction;
  messages?: string[];
  effect?: 'heart' | 'spark' | 'none';
  durationMs?: number;
  cooldownMs?: number;
}
export interface PetAnimation {
  sheet?: { columns: number; rows: number };
  actions?: Partial<Record<PetState, PetAction>>;
  head?: {x: number; y: number; width: number; height: number};
  interactions?: Partial<Record<PetGesture, PetReaction>>;
}

function record(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key));
}
function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}
function validAction(action: unknown, count: number) {
  if (typeof action === 'string') return presets.some(name => name === action);
  if (!count || !record(action, ['frames', 'fps']) || !integer(action.fps, 1, 24) ||
      !Array.isArray(action.frames) || !integer(action.frames.length, 1, 64)) return false;
  for (const frame of action.frames) if (!integer(frame, 0, count - 1)) return false;
  return true;
}

type RawAnimation = { [K in keyof PetAnimation]?: unknown };
export function validPetAnimation({sheet, actions, head, interactions}: RawAnimation, hasImage: boolean) {
  let count = 0;
  if (sheet !== undefined) {
    if (!hasImage || !record(sheet, ['columns', 'rows']) ||
        !integer(sheet.columns, 1, 16) || !integer(sheet.rows, 1, 16)) return false;
    count = sheet.columns * sheet.rows;
  }
  if (actions !== undefined && (!record(actions, petStates) ||
      !Object.values(actions).every(action => validAction(action, count)))) return false;
  if (count && (!actions?.idle || typeof actions.idle === 'string')) return false;
  // Coordinates are percentages. Leave room to drag the desktop pet outside the head.
  if (head !== undefined && (!record(head, ['x','y','width','height']) ||
      !integer(head.x, 0, 90) || !integer(head.y, 0, 90) || !integer(head.width, 10, 100) ||
      !integer(head.height, 10, 70) || head.x + head.width > 100 || head.y + head.height > 100)) return false;
  if (interactions === undefined) return true;
  if (!record(interactions, petGestures)) return false;
  for (const item of Object.values(interactions)) {
    if (!record(item, ['action','effect','messages','durationMs','cooldownMs'])) return false;
    if (item.action !== undefined && !validAction(item.action, count)) return false;
    if (item.effect !== undefined && !['heart','spark','none'].some(name => name === item.effect)) return false;
    if (item.durationMs !== undefined && !integer(item.durationMs, 500, 8000)) return false;
    if (item.cooldownMs !== undefined && !integer(item.cooldownMs, 600, 60000)) return false;
    if (item.messages !== undefined) {
      if (!Array.isArray(item.messages) || !integer(item.messages.length, 1, 12)) return false;
      for (const text of item.messages) {
        if (typeof text !== 'string' || !text.trim() || text.length > 48 || /[\x00-\x1f]/.test(text)) return false;
      }
    }
  }
  return true;
}
