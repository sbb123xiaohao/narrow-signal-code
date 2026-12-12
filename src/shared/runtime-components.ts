import { Problem } from './contracts.js';

export const runtimeKinds = ['model', 'tools', 'session', 'storage', 'scheduler'] as const;
export type RuntimeKind = typeof runtimeKinds[number];

export interface RuntimeComponents {
  model: { path?: string; modelsPath?: string; response?: 'stream' | 'json' };
  tools: { code: string };
  session: { order?: 'recent' | 'title'; historyTurns?: number };
  storage: { images: 'inline' | 'binary' };
  scheduler: { order: 'due' | 'manual-first' | 'newest-first' };
}

export type RuntimeSelection = { [K in RuntimeKind]?: {id: string; revision: string} };
export type RuntimeBindings = Partial<Record<RuntimeKind, string>>;

function invalid(key: string): never { throw new Problem(400, 'plugin_manifest', 'runtime / ' + key); }
const pathPattern = /^(?:\/[a-zA-Z0-9][a-zA-Z0-9_-]*)+$/;
const enumValue = (value: unknown, options: string[]) => typeof value === 'string' && options.includes(value);

function record(value: unknown, keys: readonly string[], name: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) invalid(name);
  return value as Record<string, unknown>;
}

export function readRuntimeComponents(value: unknown): Partial<RuntimeComponents> {
  const specs = record(value, runtimeKinds, 'components');
  if (!Object.keys(specs).length) invalid('components');
  if (specs.model !== undefined) {
    const {path, modelsPath, response} = record(specs.model, ['path', 'modelsPath', 'response'], 'model');
    if ([path, modelsPath].some(value => value !== undefined && (typeof value !== 'string' || value.length > 128 || !pathPattern.test(value))) ||
        (response !== undefined && !enumValue(response, ['stream', 'json'])) ||
        (path === undefined && modelsPath === undefined && response === undefined)) invalid('model');
  }
  if (specs.tools !== undefined) {
    const {code} = record(specs.tools, ['code'], 'tools');
    if (typeof code !== 'string' || !code.trim() || code.length > 12_000) invalid('tools');
  }
  if (specs.session !== undefined) {
    const {order, historyTurns} = record(specs.session, ['order', 'historyTurns'], 'session');
    if ((order !== undefined && !enumValue(order, ['recent', 'title'])) ||
        (historyTurns !== undefined && (typeof historyTurns !== 'number' || !Number.isInteger(historyTurns) || historyTurns < 0 || historyTurns > 1000)) ||
        (order === undefined && historyTurns === undefined)) invalid('session');
  }
  if (specs.storage !== undefined && !enumValue(record(specs.storage, ['images'], 'storage').images, ['inline', 'binary'])) invalid('storage');
  if (specs.scheduler !== undefined &&
      !enumValue(record(specs.scheduler, ['order'], 'scheduler').order, ['due', 'manual-first', 'newest-first'])) invalid('scheduler');
  return value as Partial<RuntimeComponents>;
}
