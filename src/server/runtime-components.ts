import { Problem, nonempty, str } from '../shared/contracts.js';
import type { InstalledPlugin, PluginManifest } from '../shared/plugins.js';
import { runtimeKinds, type RuntimeBindings, type RuntimeComponents, type RuntimeKind, type RuntimeSelection } from '../shared/runtime-components.js';
import type { Store } from './store.js';

const key = (project: string) => 'runtimeComponents:' + project;

export function chosenRuntime<K extends RuntimeKind>(store: Store, project: string, kind: K) {
  const chosen = store.kv<RuntimeSelection>(key(project), {})[kind];
  if (!chosen) return;
  const row = store.db.prepare('SELECT manifest FROM plugins WHERE project=? AND id=? AND revision=? AND enabled=1')
    .get(project, chosen.id, chosen.revision);
  if (!row) return;
  const manifest = JSON.parse(String(row.manifest)) as PluginManifest;
  const component: RuntimeComponents[K] | undefined = manifest.runtime?.[kind];
  if (component) return {...chosen, name: manifest.name, component};
}

export function runtimeBindings(store: Store, project: string, installed: InstalledPlugin[]): RuntimeBindings {
  const assignments = store.kv<RuntimeSelection>(key(project), {});
  const effective: RuntimeBindings = {};
  for (const kind of runtimeKinds) {
    const choice = assignments[kind];
    if (choice && installed.some(row => row.enabled && row.revision === choice.revision &&
        row.manifest.id === choice.id && row.manifest.runtime?.[kind])) effective[kind] = choice.id;
  }
  return effective;
}

export function chooseRuntime(store: Store, project: string, patch: unknown, list: () => InstalledPlugin[]) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
      Object.keys(patch).some(kind => !runtimeKinds.includes(kind as RuntimeKind))) throw new Problem(400, 'invalid_input');
  store.tx(() => {
    const selected = store.kv<RuntimeSelection>(key(project), {});
    const installed = list();
    for (const [kind, raw] of Object.entries(patch) as [RuntimeKind, unknown][]) {
      if (raw === null) { delete selected[kind]; continue; }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Problem(400, 'invalid_input');
      const input = raw as Record<string, unknown>;
      const id = nonempty(input.id, 48), revision = str(input.revision, 64);
      const plugin = installed.find(row => row.manifest.id === id && row.revision === revision && row.enabled);
      if (!plugin?.manifest.runtime?.[kind]) throw new Problem(409, 'plugin_changed');
      selected[kind] = {id, revision};
    }
    store.put(key(project), selected);
  });
}
