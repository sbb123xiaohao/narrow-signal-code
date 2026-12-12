import type { Core } from './contracts.js';

/** Explicit query selection takes precedence for the standalone renderer URL. */
export function coreFromLocation(pathname: string, search: string): Core {
  const selected = new URLSearchParams(search).get('core');
  if (selected === 'work' || selected === 'daily') return selected;
  return pathname === '/daily' ? 'daily' : 'work';
}
