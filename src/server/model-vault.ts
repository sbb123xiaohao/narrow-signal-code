import type { Core, Provider } from '../shared/contracts.js';

export type RememberedKey = { base: string; key: string };
export interface ModelVault {
  supported(): boolean;
  read(core: Core): Map<string,RememberedKey>;
  set(core: Core, id: string, entry?: RememberedKey): void;
}

export function modelKeys(vault: ModelVault|undefined, core: Core, providers: Provider[]) {
  const saved = vault?.read(core);
  return new Map(providers.flatMap(provider => {
    const entry = saved?.get(provider.id);
    return entry?.base === provider.base ? [[provider.id,entry.key]] : [];
  }));
}
