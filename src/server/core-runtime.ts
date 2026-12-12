import fs from 'node:fs';
import path from 'node:path';
import type { Core, Project } from '../shared/contracts.js';
import { dailyContext, dailyScheduledReply, dailyTurn } from './daily-core.js';
import { workContext, workScheduledReply, workTurn } from './work-core.js';
import { modelKeys, type ModelVault } from './model-vault.js';
import { PluginCatalog } from './plugin-catalog.js';
import { Plugins } from './plugins.js';
import { SessionRuns } from './session-runs.js';
import { SyncClient } from './sync-client.js';
import type { Store } from './store.js';

type Stores = Record<Core, Store>;
const handlers = {
  work: { turn: workTurn, context: workContext, scheduledReply: workScheduledReply },
  daily: { turn: dailyTurn, context: dailyContext, scheduledReply: dailyScheduledReply },
};

// The foreground and background schedulers bind credentials, storage and
// model handlers by the same core identity. A tick never opens a project.
export function createCoreServices(stores: Stores, vault?: ModelVault) {
  function create(core: Core) {
    const store = stores[core];
    const keys = modelKeys(vault, core, store.settings().providers);
    return { core, store, keys, runs: new SessionRuns(), ...handlers[core] };
  }
  return { work: create('work'), daily: create('daily') };
}

export function openInteractiveCores(workspace: Stores & { dir: string }, root?: string, vault?: ModelVault) {
  const { dir, work } = workspace;
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true, mode: 0o700 });
  const legacy = path.join(dir, 'nuvora-starter');
  const native = process.platform === 'win32' ? path.join(fs.realpathSync.native(dir), 'nuvora-starter') : legacy;
  const isLegacyStarter = (value: string) => value === legacy || value === native;
  const previous = work.kv('lastProject', '');
  let workRoot = root;
  if (!workRoot && previous && (!isLegacyStarter(previous) || isLegacyStarter(work.kv('selectedProject', '')))) {
    try {
      if (fs.statSync(previous, { throwIfNoEntry: false })?.isDirectory()) workRoot = previous;
    } catch { /* A disconnected drive must not block starting Daily. */ }
  }
  const dailyRoot = path.join(dir, 'nuvora-daily');
  fs.mkdirSync(dailyRoot, { recursive: true });

  const services = createCoreServices(workspace, vault);
  function interactive(core: Core, folder?: string) {
    const service = services[core];
    const { store } = service;
    const plugins = new Plugins(store, core);
    const sync = new SyncClient(store, core);
    const catalog = new PluginCatalog(store, plugins, core);
    let project: Project | null = null;
    function open(selected: string, remember: boolean) {
      const next = store.openProject(selected);
      if (remember) store.put('selectedProject', next.root);
      plugins.permissions.migrateLegacy(next.id);
      project = next;
      return next;
    }
    if (folder) open(folder, core === 'work' && Boolean(root));
    return { ...service, plugins, catalog, sync, get project() { return project; },
      selectProject: (selected: string) => open(selected, true) };
  }
  const cores = { work: interactive('work', workRoot), daily: interactive('daily', dailyRoot) };
  return { cores, isLegacyStarter };
}
