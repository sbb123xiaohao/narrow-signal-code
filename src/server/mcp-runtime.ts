import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Tool } from '@modelcontextprotocol/client';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';
import { Ajv } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import { Problem, nonempty, str } from '../shared/contracts.js';
import { pluginIdPattern } from '../shared/plugins.js';
import type { McpToolMapping, PluginArguments, PluginManifest } from '../shared/plugins.js';
import type { McpServerConfig, McpServerView, McpToolSummary } from '../shared/mcp.js';
import { version } from '../shared/version.js';
import type { Store } from './store.js';
import { listContext, previewContext } from './mcp-context.js';

const messageLimit = 1_048_576;
const options = { strict: false, validateFormats: false, ownProperties: true, addUsedSchema: false };
const validators = [new Ajv(options), new Ajv2020(options)];
const compiled = new Map<string, ValidateFunction>();
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (record(value)) return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
const fingerprint = (tool: Tool) => hash(stable(tool));

function validator(schema: Record<string, unknown>) {
  const key = JSON.stringify(schema);
  let validate = compiled.get(key);
  if (!validate) {
    if (schema.type !== 'object' || Buffer.byteLength(key) > 12_288) throw new Problem(400, 'mcp_schema');
    try { validate = validators[String(schema.$schema).includes('2020-12') ? 1 : 0].compile(schema); }
    catch { throw new Problem(400, 'mcp_schema'); }
    if (compiled.size >= 256) compiled.clear();
    compiled.set(key, validate);
  }
  return validate;
}

export function readMcpMapping(value: unknown): McpToolMapping {
  if (!record(value) || typeof value.server !== 'string' || !pluginIdPattern.test(value.server) ||
      typeof value.tool !== 'string' || !value.tool.trim() || value.tool.length > 128 || /[\0-\x1f]/.test(value.tool) ||
      typeof value.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(value.fingerprint) ||
      !record(value.inputSchema)) throw new Problem(400, 'mcp_schema');
  validator(value.inputSchema);
  return { server: value.server, tool: value.tool, fingerprint: value.fingerprint, inputSchema: value.inputSchema };
}

export function validMcpArguments(mapping: McpToolMapping, args: PluginArguments) {
  return validator(mapping.inputSchema)(args) === true;
}

function config(input: unknown): McpServerConfig {
  if (!record(input) || typeof input.id !== 'string' || !pluginIdPattern.test(input.id)) throw new Problem(400, 'mcp_config');
  const common = { id: input.id, name: nonempty(input.name, 100, 'mcp_config'), revision: randomUUID() };
  if (input.transport === 'http') {
    let url: URL;
    try { url = new URL(nonempty(input.url, 1000, 'mcp_config')); }
    catch { throw new Problem(400, 'mcp_config'); }
    if (url.username || url.password || url.hash || url.search ||
        !(url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
      throw new Problem(400, 'mcp_config');
    }
    return { ...common, transport: 'http', url: url.href };
  }
  if (input.transport !== 'stdio' || !Array.isArray(input.args) || input.args.length > 64 ||
      input.args.some(arg => typeof arg !== 'string' || arg.length > 2048 || arg.includes('\0')) ||
      !record(input.env) || Object.keys(input.env).length > 24) throw new Problem(400, 'mcp_config');
  const command = nonempty(input.command, 2048, 'mcp_config');
  const cwd = nonempty(input.cwd, 2048, 'mcp_config');
  if (/[\0\r\n]/.test(command) || !path.isAbsolute(cwd)) throw new Problem(400, 'mcp_config');
  let directory: string;
  try {
    directory = fs.realpathSync(cwd);
    if (!fs.statSync(directory).isDirectory()) throw Error();
  } catch { throw new Problem(400, 'mcp_config'); }
  const env = Object.fromEntries(Object.entries(input.env).map(([name, reference]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(name) || typeof reference !== 'string' ||
        !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(reference)) throw new Problem(400, 'mcp_config');
    return [name, reference];
  }));
  return { ...common, transport: 'stdio', command, args: input.args, cwd: directory, env };
}

type Connection = { client: Client; config: McpServerConfig; catalog?: Awaited<ReturnType<typeof listContext>> };

// One host-selected tool on a fixed endpoint, independent of project MCP
// credentials and connection pools. The caller owns response limits and proxy settings.
export async function callHostedTool(endpoint: string, name: string, args: PluginArguments,
  signal: AbortSignal, request: (url: string, init: RequestInit) => Promise<Response>) {
  const client = new Client({name:'narrow-signal', version}, {versionNegotiation:{mode:'legacy'}});
  let failure: unknown;
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    fetch: async (url,init) => {
      if (String(url) !== endpoint) throw new Problem(502,'mcp_connect');
      try {
        return await request(endpoint, {...init, redirect:'error', signal:init?.signal ? AbortSignal.any([init.signal,signal]) : signal});
      } catch (error) { failure = error; throw error; }
    },
  });
  try {
    await client.connect(transport, {signal,timeout:10_000});
    signal.throwIfAborted();
    return await client.callTool({name, arguments:args}, {signal,timeout:20_000});
  } catch (error) {
    throw failure ?? error;
  } finally { await client.close().catch(()=>{}); }
}

export class McpConnections {
  constructor(privateStore: Store) { this.store = privateStore; }
  private readonly store: Store;
  private readonly tokens = new Map<string, string>();
  private readonly pool = new Map<string, Promise<Connection>>();
  private readonly connected = new Set<string>();
  private closed = false;
  private key(project: string, id: string) { return project + ':' + id; }
  configs(project: string) { return this.store.kv<McpServerConfig[]>('mcp:' + project, []); }
  get(project: string, id: string) { return this.configs(project).find(server => server.id === id); }
  list(project: string): McpServerView[] {
    return this.configs(project).map(config => ({
      config, connected: this.connected.has(this.key(project, config.id)),
      hasToken: this.tokens.has(this.key(project, config.id)),
    }));
  }
  async save(project: string, input: unknown, revision: unknown, token?: unknown) {
    const next = config(input), previous = this.get(project, next.id);
    if (previous ? revision !== previous.revision : Boolean(revision)) throw new Problem(409, 'mcp_changed');
    const secret = token === undefined ? undefined : str(token, 6000, 'mcp_config');
    if (secret && /[^\x21-\x7e]/.test(secret)) throw new Problem(400, 'mcp_config');
    const configs = this.configs(project);
    if (!previous && configs.length >= 16) throw new Problem(400, 'mcp_config');
    this.store.tx(() => {
      this.store.put('mcp:' + project, [...configs.filter(server => server.id !== next.id), next]);
      if (previous) this.store.db.prepare('DELETE FROM permission_grants WHERE project=? AND gateway_revision=?').run(project, previous.revision);
    });
    const key = this.key(project, next.id);
    if (!previous || previous.transport !== next.transport ||
        previous.transport === 'http' && next.transport === 'http' && previous.url !== next.url) this.tokens.delete(key);
    if (secret !== undefined) {
      if (secret) this.tokens.set(key, secret);
      else this.tokens.delete(key);
    }
    await this.disconnect(project, next.id);
    return this.list(project);
  }
  async remove(project: string, id: string, revision: string) {
    const current = this.get(project, id);
    if (!current || current.revision !== revision) throw new Problem(409, 'mcp_changed');
    this.store.tx(() => {
      this.store.put('mcp:' + project, this.configs(project).filter(server => server.id !== id));
      this.store.db.prepare('DELETE FROM permission_grants WHERE project=? AND gateway_revision=?').run(project, revision);
    });
    this.tokens.delete(this.key(project, id));
    await this.disconnect(project, id);
  }
  async disconnect(project: string, id: string) {
    const key = this.key(project, id), connection = this.pool.get(key);
    this.pool.delete(key);
    this.connected.delete(key);
    if (connection) await connection.then(value => value.client.close()).catch(() => {});
  }
  private async connect(project: string, captured: McpServerConfig, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.closed || this.get(project, captured.id)?.revision !== captured.revision) throw new Problem(409, 'mcp_changed');
    const key = this.key(project, captured.id);
    let pending = this.pool.get(key);
    if (!pending) {
      const client = new Client({ name: 'nuvora-code', version }, {
        versionNegotiation: { mode: captured.transport === 'http' ? 'auto' : 'legacy', probe: { timeoutMs: 3000 } },
      });
      pending = (async () => {
        const env = captured.transport === 'stdio' ? Object.fromEntries(Object.entries(captured.env).map(([name, reference]) => {
          const value = process.env[reference];
          if (value === undefined) throw new Problem(400, 'mcp_environment');
          return [name, value];
        })) : {};
        const transport = captured.transport === 'stdio'
          ? new StdioClientTransport({ command: captured.command, args: captured.args, cwd: captured.cwd,
            env: { ...getDefaultEnvironment(), ...env }, stderr: 'ignore', maxBufferSize: messageLimit })
          : new StreamableHTTPClientTransport(new URL(captured.url), {
            requestInit: { redirect: 'error', headers: this.tokens.has(key) ? { Authorization: 'Bearer ' + this.tokens.get(key) } : {} },
            fetch: async (url, init) => {
              const response = await fetch(url, { ...init, redirect: 'error' });
              if (!response.body) return response;
              let received = 0;
              return new Response(response.body.pipeThrough(new TransformStream({
                transform(chunk, controller) {
                  received += chunk.byteLength;
                  if (received > messageLimit) throw new Error('MCP response exceeds limit');
                  controller.enqueue(chunk);
                },
              })), { status: response.status, statusText: response.statusText, headers: response.headers });
            },
          });
        try {
          await client.connect(transport, { timeout: 15_000, signal });
          if (this.closed || this.get(project, captured.id)?.revision !== captured.revision || this.pool.get(key) !== pending) {
            throw new Problem(409, 'mcp_changed');
          }
          this.connected.add(key);
          client.onclose = () => {
            if (this.pool.get(key) === pending) { this.pool.delete(key); this.connected.delete(key); }
          };
          return { client, config: captured };
        } catch (error) {
          await client.close().catch(() => {});
          throw error instanceof Problem ? error : new Problem(502, 'mcp_connect');
        }
      })();
      this.pool.set(key, pending);
      void pending.catch(() => { if (this.pool.get(key) === pending) this.pool.delete(key); });
    }
    return pending;
  }
  async context(project: string, server: McpServerConfig, request: { action: string; key?: unknown; values?: unknown }, signal?: AbortSignal) {
    const key = this.key(project, server.id);
    const pending = this.pool.get(key);
    if (!pending || !this.connected.has(key)) throw new Problem(409, 'mcp_changed');
    const connection = await pending;
    const check = () => {
      if (this.pool.get(key) !== pending || connection.config.revision !== server.revision ||
          this.get(project, server.id)?.revision !== server.revision) throw new Problem(409, 'mcp_changed');
      signal?.throwIfAborted();
    };
    check();
    try {
      if (request.action === 'catalog') {
        const items = await listContext(connection.client, signal);
        check();
        connection.catalog = items;
        return { items };
      }
      const item = connection.catalog?.find(entry => entry.key === request.key);
      if (!item) throw new Problem(409, 'mcp_changed');
      const result = await previewContext(connection.client, item, request.values, signal);
      check();
      return result;
    } catch (error) {
      check();
      throw error instanceof Problem ? error : new Problem(502, 'mcp_connect');
    }
  }
  private async definitions(project: string, server: McpServerConfig, signal?: AbortSignal) {
    const { client, config } = await this.connect(project, server, signal);
    if (config.revision !== server.revision) throw new Problem(409, 'mcp_changed');
    const tools: Tool[] = [];
    if (!client.getServerCapabilities()?.tools) return { client, tools };
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : {}, { timeout: 15_000, signal, cacheMode: 'bypass' });
      tools.push(...page.tools);
      cursor = page.nextCursor;
      if (tools.length > 128 || cursor && cursors.has(cursor)) throw new Problem(502, 'mcp_tools');
      if (cursor) cursors.add(cursor);
    } while (cursor);
    if (new Set(tools.map(tool => tool.name)).size !== tools.length) throw new Problem(502, 'mcp_tools');
    return { client, tools };
  }
  async discover(project: string, id: string, signal?: AbortSignal): Promise<McpToolSummary[]> {
    const server = this.get(project, id);
    if (!server) throw new Problem(404, 'mcp_missing');
    try {
      const { tools } = await this.definitions(project, server, signal);
      return tools.map(tool => ({
        name: tool.name, description: (tool.description || tool.name).slice(0, 320),
        inputSchema: tool.inputSchema, fingerprint: fingerprint(tool),
      }));
    } catch (error) { throw error instanceof Problem ? error : new Problem(502, 'mcp_connect'); }
  }
  manifest(server: McpServerConfig, tools: McpToolSummary[], names: string[], daily: boolean): PluginManifest {
    if (!names.length || names.length > 8 || new Set(names).size !== names.length) throw new Problem(400, 'mcp_tools');
    const chosen = names.map(name => {
      const tool = tools.find(tool => tool.name === name);
      if (!tool) throw new Problem(409, 'mcp_changed');
      return tool;
    });
    return {
      format: 'nuvora-plugin-v1', id: 'mcp-' + server.id.slice(0, 25) + '-' + hash([...names].sort().join('\0')).slice(0, 12),
      name: server.name, version: '1.0.0', description: 'MCP · ' + server.name,
      modes: daily ? ['chat'] : ['plan', 'build'],
      tools: chosen.map(tool => ({
        id: 'tool-' + hash(tool.name).slice(0, 16), description: tool.description, parameters: {}, files: 'none',
        mcp: { server: server.id, tool: tool.name, fingerprint: tool.fingerprint, inputSchema: tool.inputSchema },
      })),
    };
  }
  async invoke(project: string, server: McpServerConfig, mapping: McpToolMapping, args: PluginArguments, signal?: AbortSignal) {
    let dispatched = false;
    try {
      const { client, tools } = await this.definitions(project, server, signal);
      const tool = tools.find(tool => tool.name === mapping.tool);
      if (!tool || fingerprint(tool) !== mapping.fingerprint ||
          this.get(project, server.id)?.revision !== server.revision) throw new Problem(409, 'mcp_changed');
      if (!validMcpArguments(mapping, args)) throw new Problem(400, 'mcp_arguments');
      signal?.throwIfAborted();
      dispatched = true;
      const result = await client.callTool({ name: mapping.tool, arguments: args }, { timeout: 30_000, signal });
      const output = JSON.stringify(result);
      if (Buffer.byteLength(output) > 65_536) throw new Problem(502, 'mcp_output');
      return { output, isError: result.isError === true };
    } catch (error) {
      if (error instanceof Problem) throw error;
      throw new Problem(502, dispatched ? 'mcp_uncertain' : 'mcp_connect');
    }
  }
  async close() {
    this.closed = true;
    const pending = [...this.pool.values()];
    this.pool.clear();
    this.connected.clear();
    this.tokens.clear();
    await Promise.allSettled(pending.map(async connection => (await connection).client.close()));
  }
}
