import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Problem, nonempty, str } from '../shared/contracts.js';
import type { OpenClawPlugin, PluginArguments } from '../shared/plugins.js';
import type { Store } from './store.js';

const packageName = '(?:@[a-zA-Z0-9_.-]+/)?[a-zA-Z0-9][a-zA-Z0-9_.-]*(?:@[a-zA-Z0-9][a-zA-Z0-9_.+-]*)?';
const sourceSpec = new RegExp('^(?:(?:npm|clawhub):)?' + packageName + '$');
const installedId = /^[a-zA-Z0-9][a-zA-Z0-9_.:/@-]{0,179}$/;
// Keep explicitly configured plugin tools separate from Gateway admin and host tools.
const systemTools = new Set([
  'exec','spawn','shell','process','read','write','edit','fs_write','fs_delete','fs_move','apply_patch',
  'sessions_spawn','sessions_send','cron','gateway','nodes','browser','portal','message','openclaw',
]);
export function isGatewayTool(name: unknown): name is string {
  return typeof name === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,95}$/.test(name) && !systemTools.has(name.toLowerCase());
}

type GatewayConfig = { base: string; revision: string };
export class OpenClawGateway {
  constructor(store: Store) { this.store = store; }
  private readonly store: Store;
  private readonly keys = new Map<string, string>();

  get(project: string) { return this.store.kv<GatewayConfig | null>('openclaw:' + project, null); }
  view(project: string) { return { base: this.get(project)?.base ?? '', hasKey: Boolean(this.key(project)) }; }
  private key(project: string) { return this.keys.get(project) ?? ''; }
  save(project: string, address: unknown, rawKey: unknown) {
    const input = nonempty(address, 512, 'openclaw_address');
    let url: URL;
    try { url = new URL(input); } catch { throw new Problem(400, 'openclaw_address'); }
    if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
        url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new Problem(400, 'openclaw_address');
    }
    const key = str(rawKey ?? '', 500, 'openclaw_address').trim();
    if (/[^\x21-\x7e]/.test(key)) throw new Problem(400, 'openclaw_address');
    const current = this.get(project);
    if (current?.base !== url.origin || key) {
      this.store.tx(() => {
        this.store.put('openclaw:' + project, { base: url.origin, revision: randomUUID() });
        this.store.db.prepare("DELETE FROM permission_grants WHERE project=? AND gateway_revision<>''").run(project);
      });
      if (current?.base !== url.origin) this.keys.delete(project);
      if (key) this.keys.set(project, key);
    }
    return this.view(project);
  }
  async invoke(project: string, config: GatewayConfig, tool: string, args: PluginArguments, id: string, cancellation?: AbortSignal) {
    const key = this.key(project);
    const timeout = AbortSignal.timeout(20_000);
    const signal = cancellation ? AbortSignal.any([timeout,cancellation]) : timeout;
    if(cancellation?.aborted)throw new Problem(409, 'tool_cancelled');
    let response: Response;
    try {
      response = await fetch(config.base + '/tools/invoke', {
        method: 'POST', redirect: 'error', signal,
        headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
        body: JSON.stringify({ tool, args, idempotencyKey: id }),
      });
    } catch { throw new Problem(502, 'openclaw_uncertain'); }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      const code = response.status === 401 ? 'openclaw_auth' :
        [400,403,404,429].includes(response.status) ? 'openclaw_tool_policy' : 'openclaw_uncertain';
      throw new Problem(502, code);
    }
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let length = 0;
    try {
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > 32_768) throw new Problem(502, 'openclaw_result_too_large');
        chunks.push(Buffer.from(value));
      }
      const reply = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (reply?.ok !== true || !Object.hasOwn(reply, 'result')) throw new Problem(502, 'openclaw_uncertain');
      return JSON.stringify(reply.result);
    } catch (e) {
      if (e instanceof Problem) throw e;
      throw new Problem(502, 'openclaw_uncertain');
    } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
  }
}

function locateCLI() {
  const configured = process.env.NUVORA_OPENCLAW_CLI;
  const windows = process.platform === 'win32';
  const binDirectories = (process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute);
  const standard = windows && process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm')] :
    ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin')];
  const entries = configured ? [configured] : [...new Set([...binDirectories, ...standard])].flatMap(bin =>
    windows ? [path.join(bin, 'openclaw.exe'), path.join(bin, 'node_modules', 'openclaw', 'openclaw.mjs')] :
      [path.join(bin, 'openclaw')]);
  for (const entry of entries) {
    if (!path.isAbsolute(entry)) continue;
    try {
      const target = fs.realpathSync(entry);
      if (!fs.statSync(target).isFile()) continue;
      if (/\.(?:mjs|cjs|js)$/i.test(target)) {
        for (const bin of [...binDirectories, ...standard]) {
          const file=path.join(bin,windows?'node.exe':'node');
          try { fs.accessSync(file,fs.constants.X_OK); if(fs.statSync(file).isFile()) return {file,prefix:[target],electron:false}; }
          catch { /* Use the next Node installation or Narrow Signal's runtime. */ }
        }
        return { file: process.execPath, prefix: [target], electron: Boolean(process.versions.electron) };
      }
      if (windows && !/\.exe$/i.test(target)) continue;
      fs.accessSync(target, fs.constants.X_OK);
      return { file: target, prefix: [], electron: false };
    } catch { /* Search the next executable directory. */ }
  }
}

function installSource(value: unknown) {
  const source = nonempty(value, 2048, 'openclaw_source');
  if (sourceSpec.test(source)) return source;
  const fromPack = source.startsWith('npm-pack:');
  const location = fromPack ? source.slice(9) : source;
  if (path.isAbsolute(location)) {
    try {
      const local = fs.realpathSync(location);
      const stat = fs.statSync(local);
      if (fromPack && stat.isFile() && local.endsWith('.tgz')) return 'npm-pack:' + local;
      if (!fromPack && (stat.isDirectory() || (stat.isFile() && /\.(?:tgz|zip|tar\.gz)$/i.test(local)))) return local;
    } catch { /* Report an invalid installation source. */ }
  }
  throw new Problem(400, 'openclaw_source');
}

function plain(text: string) {
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').trim();
}

function inventory(stdout: string): OpenClawPlugin[] {
  const first = stdout.search(/^\s*\{/m);
  const last = stdout.lastIndexOf('}');
  let data: unknown;
  try { data = JSON.parse(stdout.slice(first, last + 1)); }
  catch { throw new Problem(502, 'openclaw_reply'); }
  if (!data || typeof data !== 'object' || !('plugins' in data) || !Array.isArray(data.plugins)) {
    throw new Problem(502, 'openclaw_reply');
  }
  return data.plugins.filter(row => row && typeof row.id === 'string' && installedId.test(row.id)).map(row => ({
    id: row.id, name: String(row.name ?? row.id).slice(0, 160),
    version: String(row.version ?? '').slice(0, 60),
    enabled: row.enabled === true, status: String(row.status ?? '').slice(0, 100),
  }));
}

export class OpenClaw {
  private active: AbortController | undefined;

  async action(action: unknown, value: unknown) {
    if (typeof action !== 'string' || !['list', 'install', 'install-reviewed', 'enable', 'disable', 'preview-remove', 'remove'].includes(action)) throw new Problem(400, 'invalid_input');
    if (this.active) throw new Problem(409, 'openclaw_busy');
    const cli = locateCLI();
    if (!cli) throw new Problem(404, 'openclaw_missing');
    let args: string[];
    if (action === 'list') args = ['list', '--json'];
    else if (action === 'install' || action === 'install-reviewed') {
      args = ['install', installSource(value)];
      // OpenClaw still owns capability consent and installation-policy checks.
      if (action === 'install-reviewed') args.push('--force');
    }
    else {
      if (typeof value !== 'string' || !installedId.test(value)) throw new Problem(400, 'invalid_input');
      if (action === 'remove' || action === 'preview-remove') args = ['uninstall', value, action === 'remove' ? '--force' : '--dry-run'];
      else args = [action, value];
    }
    const controller = new AbortController();
    this.active = controller;
    try {
      const stdout = await new Promise<string>((resolve, reject) => {
        execFile(cli.file, [...cli.prefix, 'plugins', ...args], {
          cwd: os.homedir(),
          env: { ...process.env, ...(cli.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}), NO_COLOR: '1' },
          signal: controller.signal, timeout: 600_000, maxBuffer: 2_000_000, windowsHide: true,
        }, (error, output, stderr) => {
          if (error) reject(new Problem(502, 'openclaw_command', plain(stderr || output).slice(-4000)));
          else resolve(plain(output));
        }).stdin?.end();
      });
      return action === 'list' ? { plugins: inventory(stdout) } : { ok: true, detail: stdout.slice(-2000) };
    } finally { this.active = undefined; }
  }

  close() { this.active?.abort(); }
}
