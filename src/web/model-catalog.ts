import { t } from './i18n.js';
import type { Provider } from '../shared/contracts.js';
import type { CatalogModel, ModelCatalog } from '../shared/model-catalog.js';
import type { UIProvider } from './state.js';

export interface ModelService {
  id: string;
  name: string;
  connection?: Pick<Provider, 'kind' | 'base'>;
  models: CatalogModel[];
  profiles: UIProvider[];
}

export const officialModelConnections = [
  { id:'openai', name:'OpenAI API', kind:'compatible', base:'https://api.openai.com/v1', env:'OPENAI_API_KEY' },
  { id:'anthropic', name:'Anthropic · Claude API', kind:'anthropic', base:'https://api.anthropic.com/v1', env:'ANTHROPIC_API_KEY' },
] as const;

let catalog: ModelCatalog | undefined;
let loading: Promise<void> | undefined;

export const modelCatalogLoaded = () => Boolean(catalog);

export function loadCatalog() {
  if (catalog) return Promise.resolve();
  return loading ??= fetch('/model-catalog.json').then(async response => {
    if (!response.ok) throw Error(t('catalogUnavailable'));
    catalog = await response.json() as ModelCatalog;
  }).finally(() => { loading = undefined; });
}

function connectionKey({ kind, base }: Pick<Provider, 'kind' | 'base'>) {
  return kind + '|' + base.replace(/\/+$/, '');
}

export function modelServices(profiles: UIProvider[]): ModelService[] {
  const services: ModelService[] = (catalog?.providers ?? []).map(provider => ({
    id: 'catalog:' + provider.id,
    name: provider.name,
    connection: provider.connection,
    models: provider.models,
    profiles: [],
  }));
  const byConnection = new Map<string, ModelService[]>();
  for (const { id, name, kind, base } of officialModelConnections) {
    const serviceId = 'catalog:' + id;
    const service = services.find(item => item.id === serviceId);
    if (service) {
      service.name = name;
      service.connection = { kind, base };
    } else services.push({ id: serviceId, name, connection: { kind, base }, models: [], profiles: [] });
  }
  for (const service of services) {
    if (!service.connection) continue;
    const key = connectionKey(service.connection);
    const group = byConnection.get(key);
    if (group) group.push(service);
    else byConnection.set(key, [service]);
  }
  const local = new Map<string, ModelService>();
  for (const profile of profiles) {
    if (profile.kind==='chatgpt') continue;
    const key = connectionKey(profile);
    const matches = byConnection.get(key) ?? [];
    const service = matches.find(match => officialModelConnections.some(official => match.id === 'catalog:' + official.id))
      ?? (matches.length === 1 ? matches[0] : matches.find(match => match.name === profile.name));
    const group = service ?? local.get(key);
    if (group) group.profiles.push(profile);
    else {
      const { id, name, kind, base } = profile;
      const localService = { id: 'local:' + id, name, connection: { kind, base }, models: [], profiles: [profile] };
      local.set(key, localService);
      services.push(localService);
    }
  }

  return services.sort((a, b) => a.name.localeCompare(b.name));
}
