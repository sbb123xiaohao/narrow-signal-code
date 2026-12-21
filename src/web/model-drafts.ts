import type { Provider } from '../shared/contracts.js';
import type { UIProvider } from './state.js';

export type ModelKeyOptions = {copyKeyFrom?: string; rememberKey?: boolean};
export type ModelDraft = UIProvider & { copiedFrom?: string };

export function newModelDraft(source?: UIProvider): ModelDraft {
  return {
    id: crypto.randomUUID(),
    name: source?.name ?? 'Custom API',
    kind: source?.kind ?? 'compatible',
    base: source?.base ?? 'http://127.0.0.1:8000/v1',
    env: source?.env ?? '',
    model: '',
    context: 32768,
    contextLimit: true,
    inputRate: 0,
    outputRate: 0,
    effort: 'default',
    ...(source ? { copiedFrom: source.id, hasKey: source.hasKey } : {}),
  };
}

export function modelProfileLabel({ name, model }: Pick<Provider, 'name' | 'model'>) {
  return model && model !== name ? `${name} · ${model}` : name;
}

export function modelKeySource(draft: ModelDraft, profiles: UIProvider[]) {
  const source = profiles.find(profile => profile.id === draft.copiedFrom);
  if (source?.base === draft.base && source.kind === draft.kind && source.env === draft.env) return source.id;
}
