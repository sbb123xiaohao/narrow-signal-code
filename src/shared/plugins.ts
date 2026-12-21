import type { Core, Mode } from './contracts.js';
import type { AuditDecision, PermissionSource, SandboxBackend } from './permissions.js';
import type { Customization } from './customization.js';

export const pluginModes: readonly Mode[] = ['chat', 'plan', 'build'];
export const projectPluginLimit = 48;
export const pluginManifestLimit = 64_000;
export const pluginIdPattern = /^[a-z][a-z0-9-]{0,47}$/;

export const pluginFormats = ['nuvora-plugin-v1', 'nuvora-plugin-v2'] as const;
export type PluginFormat = typeof pluginFormats[number];
export const pluginRuntimes = ['quickjs', 'node'] as const;
export type PluginRuntime = typeof pluginRuntimes[number];
export const pluginPermissions = ['fs:read', 'fs:write', 'net', 'exec', 'env'] as const;
export type PluginPermission = typeof pluginPermissions[number];

export function pluginFitsCore(modes:readonly Mode[],selectedFiles:boolean,core:Core,nodeTools=false) {
  return core==='daily'?modes.includes('chat')&&!selectedFiles&&!nodeTools:modes.some(mode=>mode!=='chat');
}

export function pluginUsesNode(tools: readonly PluginTool[]) {
  return tools.some(tool => tool.runtime === 'node');
}

export function providesAppearance(plugin: PluginManifest) {
  const ui = plugin.customization;
  return Boolean(plugin.theme || ui?.light || ui?.dark || ui?.interface || ui?.variables ||
    ui?.intro || ui?.images?.background || ui?.images?.intro);
}

export interface PluginParameter {
  type: 'string' | 'number' | 'integer' | 'boolean';
  description: string;
  required: boolean;
}

interface ToolDescription {
  id: string;
  description: string;
  parameters: Record<string, PluginParameter>;
}

// The tool wire format and permission rules use the same provider field for
// host and extension calls. ':' keeps this identity outside the plugin namespace.
export const commandToolSource = 'nuvora-restricted-command';
export const workspaceToolSource = 'builtin:workspace';
export const workspaceOperations = [
  'list-directory', 'find-files', 'read-lines', 'search-text', 'list-symbols', 'find-references', 'compare-files', 'navigate-code', 'read-result',
] as const;
export type WorkspaceOperation = typeof workspaceOperations[number];

export type PluginTool = ToolDescription & (
  { files: 'workspace'; workspace: WorkspaceOperation; code?: never; runtime?: never; permissions?: never; openClaw?: never; mcp?: never } |
  { files: 'none' | 'selected'; code: string; runtime?: 'quickjs'; permissions?: never; openClaw?: never; mcp?: never } |
  { files: 'none' | 'selected'; code: string; runtime: 'node'; permissions: PluginPermission[]; openClaw?: never; mcp?: never } |
  { files: 'none'; openClaw: string; code?: never; runtime?: never; permissions?: never; mcp?: never } |
  { files: 'none'; mcp: McpToolMapping; code?: never; runtime?: never; permissions?: never; openClaw?: never }
);

export interface McpToolMapping {
  server: string;
  tool: string;
  fingerprint: string;
  inputSchema: Record<string, unknown>;
}
export interface PluginTheme {
  accent: string;
  banner: string;
}

export interface PluginSkill {
  id: string;
  name: string;
  description: string;
  body: string;
}

export interface PluginManifest {
  format: PluginFormat;
  id: string;
  name: string;
  version: string;
  description: string;
  modes: Mode[];
  tools: PluginTool[];
  titlebar?: import('./titlebar.js').TitlebarExtension;
  theme?: PluginTheme;
  customization?: Customization;
  runtime?: Partial<import('./runtime-components.js').RuntimeComponents>;
  pages?: import('./runtime-components.js').PluginPage[];
  skills?: PluginSkill[];
}

export interface InstalledPlugin {
  manifest: PluginManifest;
  enabled: boolean;
  revision: string;
  catalog?: PluginCatalogOrigin;
}

export interface PluginFolderListing {
  directories: { id: 'user' | 'project'; path: string }[];
  entries: { directory: 'user' | 'project'; file: string; manifest: PluginManifest; compatible: boolean }[];
  issues: { directory: 'user' | 'project'; file: string; code: string }[];
}

export interface PluginCatalogOrigin {
  source:string;
  sha256:string;
}

export type PluginArgument = string | number | boolean | null | PluginArgument[] | { [key: string]: PluginArgument };
export type PluginArguments = Record<string, PluginArgument>;

export interface PluginCall {
  id: string;
  message: string;
  plugin: string;
  name: string;
  tool: string;
  mode: Mode;
  args: PluginArguments;
  files: string[];
  target: string | null;
  status: 'pending' | 'running' | 'done' | 'rejected' | 'failed';
  output: string | null;
  error: string | null;
  source?: PermissionSource;
  decision?: AuditDecision;
  effectiveScope?: string;
  expiresAt?: number | null;
  actionLabel?: string;
  oneTimeOnly?: boolean;
  sandboxBackend?: SandboxBackend;
  toolExecutor?: string;
  runtime?: 'mcp' | 'openclaw' | 'node';
  permissions?: PluginPermission[];
}

export interface OpenClawPlugin {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  status: string;
}

export const examplePlugin: PluginManifest = {
  format: 'nuvora-plugin-v1',
  id: 'text-stats',
  name: 'Text statistics',
  version: '1.0.0',
  description: 'Count lines, words and characters in text supplied by the conversation.',
  modes: ['chat', 'plan', 'build'],
  tools: [{
    id: 'count',
    description: 'Count lines, words and characters in the supplied text.',
    parameters: { text: { type: 'string', description: 'Text to count', required: true } },
    files: 'none',
    code: "const text = args.text;\nreturn { lines: text ? text.split(/\\r?\\n/).length : 0, words: text.trim() ? text.trim().split(/\\s+/).length : 0, characters: Array.from(text).length };",
  }],
};

export const exampleTheme: PluginManifest = {
  format: 'nuvora-plugin-v1',
  id: 'deep-blue',
  name: 'Deep Blue',
  version: '1.0.0',
  description: 'A blue accent and banner for the workbench.',
  modes: ['chat', 'plan', 'build'],
  tools: [],
  theme: { accent: '#96c9ef', banner: '#263e58' },
};
