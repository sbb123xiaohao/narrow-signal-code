import { Problem, nonempty, str, type Core } from '../shared/contracts.js';
import { createHash, randomUUID } from 'node:crypto';
import type { InstalledPlugin, PluginArguments, PluginManifest } from '../shared/plugins.js';
import { isRuntimeKind, supportsRuntime, type RuntimeBindings, type RuntimeComponents, type RuntimeKind, type RuntimeSelection } from '../shared/runtime-components.js';
import { runComponent, type ServiceScripts } from './plugin-engine.js';
import type { ApprovalMode, PermissionDecision } from '../shared/permissions.js';
import type { Store } from './store.js';

const key = (project: string) => 'runtimeComponents:' + project;

export function pluginRevision(store: Store, project: string) {
  return store.kv('pluginRevision:' + project, '');
}

export function markPluginsChanged(store: Store, project: string, invalidatedId?: string) {
  if (invalidatedId) {
    const selected = store.kv<RuntimeSelection>(key(project), {});
    for (const kind of Object.keys(selected).filter(isRuntimeKind)) {
      if (selected[kind]?.id === invalidatedId) delete selected[kind];
    }
    store.put(key(project), selected);
  }
  store.put('pluginRevision:' + project, randomUUID());
}

function selectedComponent<K extends RuntimeKind>(store: Store, project: string, kind: K, selection: RuntimeSelection) {
  const chosen = selection[kind];
  if (!chosen) return;
  const row = store.db.prepare('SELECT manifest FROM plugins WHERE project=? AND id=? AND revision=? AND enabled=1')
    .get(project, chosen.id, chosen.revision);
  if (!row) return;
  const manifest = JSON.parse(String(row.manifest)) as PluginManifest;
  const component: RuntimeComponents[K] | undefined = manifest.runtime?.[kind];
  if (component) return {...chosen, name: manifest.name, component};
}

// Resolve only declared services. The effective revision includes all linked
// providers, so a queued operation cannot silently switch its dependencies.
export function chosenRuntime<K extends RuntimeKind>(store: Store, project: string, kind: K) {
  const selection = store.kv<RuntimeSelection>(key(project), {});
  const selected = selectedComponent(store, project, kind, selection);
  if (!selected) return;
  const { component } = selected;
  let revision = selected.revision;
  let services: ServiceScripts | undefined;
  if ('uses' in component && component.uses) {
    const digest = createHash('sha256').update(revision);
    services = Object.create(null) as ServiceScripts;
    for (const name of component.uses) {
      const service = selectedComponent(store, project, `service:${name}`, selection);
      digest.update(JSON.stringify([name, service?.revision]));
      if (service) services[name] = service.component.code;
    }
    revision = digest.digest('hex');
  }
  function assertCurrent() {
    if (chosenRuntime(store, project, kind)?.revision !== revision) throw new Problem(409, 'runtime_changed');
  }
  function invoke(input: unknown, outputLimit = 64_000) {
    if (!('code' in component) || !component.code) throw new Problem(422, 'runtime_failed', kind);
    try { return runComponent(component.code, input, outputLimit, services); }
    catch { throw new Problem(422, 'runtime_failed', kind); }
  }
  return { ...selected, revision, services, assertCurrent, invoke };
}

export function componentObject(kind: RuntimeKind, value: unknown): Record<string, unknown> {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Problem(422, 'runtime_failed', kind);
  return value as Record<string, unknown>;
}

export type ModelAdapter = RuntimeComponents['model'] & {
  assertCurrent?: () => void;
  invoke?: (input: unknown, outputLimit: number) => unknown;
};

export function modelAdapter(store: Store, project: string): ModelAdapter | undefined {
  const selected = chosenRuntime(store, project, 'model');
  if (selected) return { ...selected.component, assertCurrent: selected.assertCurrent,
    invoke: selected.component.code ? selected.invoke : undefined };
}

type ApprovalRequest = { operation: 'edit'; paths: string[] } |
  { operation: 'tool' | 'command'; plugin: string; tool: string; target: string; input: PluginArguments; lowRisk: boolean };

export function approvalPolicy(store: Store, project: string, core: Core, mode: ApprovalMode,
  decision: PermissionDecision, request: ApprovalRequest) {
  const provider = chosenRuntime(store, project, 'approval');
  if (!provider || decision === 'deny') return { decision };
  const result = provider.invoke({ ...request, core, mode, decision });
  if (result !== 'ask' && result !== 'deny' && result !== 'allow') throw new Problem(422, 'runtime_failed', 'approval');
  // A denial is final. An advisory request to ask cannot introduce a new
  // approval step in Full access or for an automatic file write. Conversely,
  // a plugin cannot widen the user's grant for a manual operation.
  const direct=mode==='full' || (mode==='auto' && request.operation==='edit');
  const effective: PermissionDecision = result==='deny' ? 'deny' : result==='ask' && !direct ? 'ask' : decision;
  return { decision: effective, provider: provider.id };
}

export function runtimeBindings(store: Store, project: string, installed: InstalledPlugin[]): RuntimeBindings {
  const assignments = store.kv<RuntimeSelection>(key(project), {});
  const effective: RuntimeBindings = {};
  for (const kind of Object.keys(assignments).filter(isRuntimeKind)) {
    const choice = assignments[kind];
    if (choice && installed.some(row => row.enabled && row.revision === choice.revision &&
        row.manifest.id === choice.id && row.manifest.runtime?.[kind])) effective[kind] = choice.id;
  }
  return effective;
}

export function chooseRuntime(store: Store, project: string, patch: unknown, list: () => InstalledPlugin[], core: Core,
  expectedRevisions?: unknown) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
      Object.keys(patch).some(kind => !isRuntimeKind(kind))) throw new Problem(400, 'invalid_input');
  if (expectedRevisions !== undefined && (!expectedRevisions || typeof expectedRevisions !== 'object' ||
      Array.isArray(expectedRevisions))) throw new Problem(400, 'invalid_input');
  store.tx(() => {
    const selected = store.kv<RuntimeSelection>(key(project), {});
    const installed = list();
    for (const [kind, raw] of Object.entries(patch) as [RuntimeKind, unknown][]) {
      if (expectedRevisions !== undefined &&
          (expectedRevisions as Record<string, unknown>)[kind] !== (selected[kind]?.revision ?? null))
        throw new Problem(409, 'plugin_changed');
      if (raw === null) { delete selected[kind]; continue; }
      if (!supportsRuntime(core, kind)) throw new Problem(400, 'core_mode');
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Problem(400, 'invalid_input');
      const input = raw as Record<string, unknown>;
      const id = nonempty(input.id, 48), revision = str(input.revision, 64);
      const plugin = installed.find(row => row.manifest.id === id && row.revision === revision && row.enabled);
      if (!plugin?.manifest.runtime?.[kind]) throw new Problem(409, 'plugin_changed');
      selected[kind] = {id, revision};
    }
    store.put(key(project), selected);
    if (Object.keys(patch).length) markPluginsChanged(store, project);
  });
}
