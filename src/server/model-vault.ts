import { Problem, type Core, type Provider } from '../shared/contracts.js';
import type { Store } from './store.js';

export { providerLimit } from '../shared/contracts.js';

export type RememberedKey = { base: string; key: string };
export interface ModelVault {
  supported(): boolean;
  read(core: Core): Map<string,RememberedKey>;
  set(core: Core, id: string, entry?: RememberedKey): void;
}

export type VaultUpdate = { vault: ModelVault; core: Core; id: string; entry?: RememberedKey };

// Validate the request before calling this. A failed vault write rolls back
// the database change, and a failed commit restores the previous credential.
export function saveWithVault(store: Store, save: () => void, update?: VaultUpdate) {
  if (!update) return save();
  const {vault, core, id, entry} = update;
  const previous = vault.read(core).get(id);
  const write = (value?: RememberedKey) => {
    try { vault.set(core, id, value); }
    catch { throw new Problem(409, 'key_storage'); }
  };
  let written = false;
  try {
    store.tx(() => {
      save();
      write(entry);
      written = true;
    });
  } catch (error) {
    if (written) write(previous);
    throw error;
  }
}

export function modelKeys(vault: ModelVault|undefined, core: Core, providers: Provider[]) {
  const saved = vault?.read(core);
  return new Map(providers.flatMap(provider => {
    const entry = saved?.get(provider.id);
    return entry?.base === provider.base ? [[provider.id,entry.key]] : [];
  }));
}
