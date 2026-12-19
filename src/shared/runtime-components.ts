import { Problem, type Core } from './contracts.js';

export interface PluginView {
  surface?: 'conversation' | 'workspace';
  title: string;
  html: string;
  css?: string;
  script?: string;
}
export type PluginPage = PluginView & { id: string };
interface ScriptProvider { code: string; uses?: string[] }
export const toolTargets = ['quickjs', 'node', 'mcp', 'openclaw', 'checks', 'search', 'workspace'] as const;
export type ToolTarget = typeof toolTargets[number];
export type ServiceKind = `service:${string}`;
const serviceName = /^[a-z][a-z0-9-]{0,47}$/;

export function isServiceKind(key: string): key is ServiceKind {
  return key.startsWith('service:') && serviceName.test(key.slice(8));
}

export interface RuntimeComponents {
  [name: ServiceKind]: { code: string };
  model: Partial<ScriptProvider> & { path?: string; modelsPath?: string; response?: 'stream' | 'json'; protocol?: 'compatible' | 'anthropic' | 'opencode' };
  tools: ScriptProvider & { targets?: ToolTarget[] };
  agentLoop: ScriptProvider & { maxSteps?: number };
  patch: ScriptProvider;
  language: ScriptProvider;
  context: ScriptProvider;
  hooks: ScriptProvider;
  approval: ScriptProvider;
  sandbox: ScriptProvider & { description: string };
  sessionLog: ScriptProvider;
  ui: PluginView;
  session: { order?: 'recent' | 'title'; historyTurns?: number };
  storage: { images: 'inline' | 'binary' };
  scheduler: { order: 'due' | 'manual-first' | 'newest-first' };
}

export type RuntimeKind = keyof RuntimeComponents;
export type RuntimeSelection = { [K in RuntimeKind]?: {id: string; revision: string} };
export type RuntimeBindings = Partial<Record<RuntimeKind, string>>;

function invalid(key: string): never { throw new Problem(400, 'plugin_manifest', 'runtime / ' + key); }
const pathPattern = /^(?:\/[a-zA-Z0-9][a-zA-Z0-9_-]*)+$/;
const enumValue = (value: unknown, options: string[]) => typeof value === 'string' && options.includes(value);

function record(value: unknown, keys: readonly string[], name: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) invalid(name);
  return value as Record<string, unknown>;
}

function checkScript(code: unknown, name: string) {
  if (typeof code !== 'string' || !code.trim() || code.length > 12_000) invalid(name);
}

function checkView(value: unknown, page: boolean) {
  const { title, html, css, script, surface, id } = record(value, ['title','html','css','script','surface', ...(page ? ['id'] : [])], 'ui');
  if (typeof title !== 'string' || !title.trim() || title.length > 64 ||
      typeof html !== 'string' || !html.trim() || html.length > 24_000 ||
      [css,script].some(v => v !== undefined && (typeof v !== 'string' || v.length > 12_000)) ||
      (surface !== undefined && !enumValue(surface, ['conversation', 'workspace'])) ||
      (page && (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(id)))) invalid('ui');
}

export function readPluginPages(value: unknown): PluginPage[] {
  if (!Array.isArray(value) || !value.length || value.length > 8) invalid('pages');
  for (const page of value) checkView(page, true);
  if (new Set(value.map(page => page.id)).size !== value.length) invalid('pages');
  return value;
}

// Each declaration participates in manifest validation, binding and the settings UI.
type BuiltinKind = Exclude<RuntimeKind, ServiceKind>;
const validators: Record<BuiltinKind, (spec: unknown) => void> = {
  model(spec) {
    const {path, modelsPath, response, code, protocol} = record(spec, ['path', 'modelsPath', 'response', 'code', 'protocol'], 'model');
    if (code !== undefined) checkScript(code, 'model');
    if (protocol !== undefined && (!code || !enumValue(protocol, ['compatible','anthropic','opencode']))) invalid('model');
    if ([path, modelsPath].some(value => value !== undefined && (typeof value !== 'string' || value.length > 128 || !pathPattern.test(value))) ||
        (response !== undefined && !enumValue(response, ['stream', 'json'])) ||
        (path === undefined && modelsPath === undefined && response === undefined && code === undefined)) invalid('model');
  },
  tools(spec) {
    const {code, targets} = record(spec, ['code','targets'], 'tools');
    checkScript(code, 'tools');
    if (targets !== undefined && (!Array.isArray(targets) || !targets.length || targets.length > toolTargets.length ||
        new Set(targets).size !== targets.length || targets.some(value => !toolTargets.includes(value)))) invalid('tools');
  },
  agentLoop(spec) {
    const { code, maxSteps } = record(spec, ['code','maxSteps'], 'agentLoop');
    checkScript(code, 'agentLoop');
    if (maxSteps !== undefined && (typeof maxSteps !== 'number' || !Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 8)) invalid('agentLoop');
  },
  patch: spec => checkScript(record(spec, ['code'], 'patch').code, 'patch'),
  language: spec => checkScript(record(spec, ['code'], 'language').code, 'language'),
  context: spec => checkScript(record(spec, ['code'], 'context').code, 'context'),
  hooks: spec => checkScript(record(spec, ['code'], 'hooks').code, 'hooks'),
  approval: spec => checkScript(record(spec, ['code'], 'approval').code, 'approval'),
  sandbox(spec) {
    const { code, description } = record(spec, ['code','description'], 'sandbox');
    checkScript(code, 'sandbox');
    if (typeof description !== 'string' || !description.trim() || description.length > 320) invalid('sandbox');
  },
  sessionLog: spec => checkScript(record(spec, ['code'], 'sessionLog').code, 'sessionLog'),
  ui: spec => checkView(spec, false),
  session(spec) {
    const {order, historyTurns} = record(spec, ['order', 'historyTurns'], 'session');
    if ((order !== undefined && !enumValue(order, ['recent', 'title'])) ||
        (historyTurns !== undefined && (typeof historyTurns !== 'number' || !Number.isInteger(historyTurns) || historyTurns < 0 || historyTurns > 1000)) ||
        (order === undefined && historyTurns === undefined)) invalid('session');
  },
  storage(spec) {
    if (!enumValue(record(spec, ['images'], 'storage').images, ['inline', 'binary'])) invalid('storage');
  },
  scheduler(spec) {
    if (!enumValue(record(spec, ['order'], 'scheduler').order, ['due', 'manual-first', 'newest-first'])) invalid('scheduler');
  },
};

export const runtimeKinds = Object.keys(validators) as BuiltinKind[];
export function isRuntimeKind(key: string): key is RuntimeKind {
  return Object.hasOwn(validators, key) || isServiceKind(key);
}

export function availableRuntimeKinds(manifests: { runtime?: Partial<RuntimeComponents> }[]): RuntimeKind[] {
  const services = manifests.flatMap(manifest => Object.keys(manifest.runtime ?? {}).filter(isServiceKind));
  return [...runtimeKinds, ...new Set(services.sort())];
}

export const supportsRuntime = (core: Core, kind: RuntimeKind) => !['patch','sandbox','language','hooks'].includes(kind) || core === 'work';

export function readRuntimeComponents(value: unknown): Partial<RuntimeComponents> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) invalid('components');
  for (const [kind, spec] of Object.entries(value)) {
    if (!isRuntimeKind(kind)) invalid(kind);
    if (isServiceKind(kind)) {
      checkScript(record(spec, ['code'], kind).code, kind);
      continue;
    }
    if (spec && typeof spec === 'object' && Object.hasOwn(spec, 'uses')) {
      const { uses, ...provider } = spec;
      if (typeof provider.code !== 'string' || !Array.isArray(uses) || !uses.length || uses.length > 8 ||
          new Set(uses).size !== uses.length || uses.some(name => typeof name !== 'string' || !serviceName.test(name))) invalid(kind);
      validators[kind](provider);
    } else validators[kind](spec);
  }
  return value as Partial<RuntimeComponents>;
}
