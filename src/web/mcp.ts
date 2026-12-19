import { browseContext } from './mcp-context.js';
import { t, err } from './i18n.js';
import { api, btn, E, modal, opts, toast } from './ui.js';
import { getOver, getProject, workspace } from './state.js';
import { pluginLoading, pluginPage } from './plugins.js';
import type { McpServerView, McpToolSummary } from '../shared/mcp.js';

let servers: McpServerView[] = [];
let selected = '';
let project = '';
let tools: McpToolSummary[] = [];
let epoch = 0;

function paint() {
  const entry = servers.find(server => server.config.id === selected);
  const config = entry?.config;
  const field = (label: string, input: string) => '<label class="field"><span>' + E(t(label)) + '</span>' + input + '</label>';
  const input = (name: string, value: string, extra = '') => '<input name="' + name + '" value="' + E(value) + '" ' + extra + '>';
  const local = config?.transport === 'stdio' ? config : undefined;
  const http = config?.transport === 'http' ? config : undefined;
  pluginPage('mcp',
    '<p class="hint">MCP · ' + E(t('executionExternal')) + '. ' + E(t('externalToolWarning')) + '</p>' +
    '<div class="plugin-list">' + servers.map(server => '<article class="plugin-row"><div class="plugin-row-head"><strong>' +
      E(server.config.name) + '</strong><span>' + E(t(server.connected ? 'mcpConnected' : 'mcpDisconnected')) +
      '</span></div><p class="plugin-meta">' + E(server.config.transport === 'http' ? server.config.url : server.config.command) +
      '</p><div class="actions">' + btn('mcp-edit', t('pluginEdit'), '', 'btn', server.config.id) +
      btn('mcp-connect', t('mcpConnect'), '', 'btn', server.config.id) +
      (server.connected ? btn('mcp-browse', t('mcpBrowse'), '', 'btn', server.config.id) + btn('mcp-disconnect', t('mcpDisconnect'), '', 'btn', server.config.id) : '') +
      btn('mcp-remove', t('remove'), '', 'btn danger', server.config.id) + '</div></article>').join('') + '</div>' +
    '<div class="actions">' + btn('mcp-new', t('mcpAdd'), 'plus', 'btn') + '</div>' +
    '<form id="mcp-config">' +
    field('name', input('name', config?.name ?? '', 'required maxlength="100"')) +
    field('mcpId', input('id', config?.id ?? '', 'required pattern="[a-z][a-z0-9-]{0,47}" maxlength="48" ' + (entry ? 'readonly' : ''))) +
    field('mcpTransport', '<select name="transport">' + opts([['stdio', t('mcpLocal')], ['http', t('mcpRemote')]], config?.transport ?? 'stdio') + '</select>') +
    '<div data-mcp-stdio>' +
    field('mcpCommand', input('command', local?.command ?? 'node', 'maxlength="2048"')) +
    field('mcpArgs', '<textarea name="args" rows="2" spellcheck="false">' + E(JSON.stringify(local?.args ?? [])) + '</textarea>') +
    field('mcpCwd', input('cwd', local?.cwd ?? getProject().root, 'maxlength="2048"')) +
    field('mcpEnv', '<textarea name="env" rows="2" spellcheck="false">' + E(JSON.stringify(local?.env ?? {})) + '</textarea>') +
    '<p class="hint">' + E(t('mcpEnvHelp')) + '</p></div>' +
    '<div data-mcp-http>' + field('endpoint', input('url', http?.url ?? '', 'type="url" maxlength="1000" placeholder="https://example.com/mcp"')) +
    field('mcpToken', '<input name="token" type="password" autocomplete="off" maxlength="6000" placeholder="' +
      E(entry?.hasToken ? t('keyPresent') : '') + '">') + '<p class="hint">' + E(t('mcpTokenHelp')) + '</p></div>' +
    '<div class="dialogactions"><button class="btn primary">' + E(t('save')) + '</button></div></form>' +
    (tools.length ? '<form id="mcp-install"><p class="hint">' + E(t('mcpToolsHelp')) + '</p>' + tools.map(tool =>
      '<label class="skillitem"><input type="checkbox" name="tools" value="' + E(tool.name) + '"><span><b>' + E(tool.name) +
      '</b><small>' + E(tool.description) + '</small></span></label><details><summary>' + E(t('pluginArguments')) +
      '</summary><pre>' + E(JSON.stringify(tool.inputSchema, null, 2)) + '</pre></details>').join('') +
      '<div class="dialogactions"><button class="btn primary">' + E(t('mcpInstall')) + '</button></div></form>' : ''), 'mcp-manager');
  const form = document.getElementById('mcp-config') as HTMLFormElement;
  const selector = form.querySelector<HTMLSelectElement>('[name=transport]')!;
  const sync = () => {
    // A hidden control still validates and blocks submission, so disable what the other transport owns.
    for (const [name, shown] of [['stdio', selector.value === 'stdio'], ['http', selector.value === 'http']] as const) {
      const block = form.querySelector<HTMLElement>('[data-mcp-' + name + ']')!;
      block.hidden = !shown;
      block.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea').forEach(control => { control.disabled = !shown; });
    }
  };
  selector.addEventListener('change', sync);
  sync();
}

export async function mcpManager() {
  const ticket = ++epoch, id = getProject().id;
  const pending = pluginLoading('mcp');
  const current = () => ticket === epoch && id === workspace().boot()?.project?.id && modal.open && pending.isConnected;
  const result = await api<{ servers: McpServerView[] }>('mcp').catch(error => {
    if (current()) { pending.querySelector('.plugin-loading')?.remove(); throw error; }
  });
  if (!result || !current()) return;
  if (project !== id) { selected = ''; tools = []; project = id; }
  servers = result.servers;
  paint();
}

export async function mcpAction(action: string, id: string, attach: (files: File[]) => Promise<boolean>) {
  if (action === 'mcp-list') { await mcpManager(); return; }
  if (action === 'mcp-new') { selected = ''; tools = []; paint(); return; }
  const server = servers.find(server => server.config.id === id);
  if (!server) throw Error(err('mcp_missing'));
  if (action === 'mcp-browse') { await browseContext(server.config, attach); return; }
  selected = id;
  tools = [];
  if (action === 'mcp-edit') { paint(); return; }
  const panel = document.getElementById('mcp-manager');
  const ticket = ++epoch;
  const buttons = panel?.querySelectorAll<HTMLButtonElement>('button');
  buttons?.forEach(button => { button.disabled = true; });
  try {
    const { revision } = server.config;
    if (action === 'mcp-connect') {
      const result = await api<{ tools: McpToolSummary[] }>('mcp', { action: 'connect', id, revision });
      if (ticket !== epoch || !modal.open || !panel?.isConnected) return;
      tools = result.tools;
      const resultList = await api<{ servers: McpServerView[] }>('mcp');
      if (ticket !== epoch || !modal.open || !panel.isConnected) return;
      servers = resultList.servers;
      paint();
      if (!tools.length) toast(t('mcpNoTools'));
    } else {
      await api('mcp', { action: action === 'mcp-remove' ? 'remove' : 'disconnect', id, revision });
      if (ticket === epoch && modal.open && panel?.isConnected) await mcpManager();
    }
  } finally { buttons?.forEach(button => { button.disabled = false; }); }
}

export async function saveMcpForm(form: HTMLFormElement, fields: FormData, reload: () => Promise<void>) {
  const button = form.querySelector<HTMLButtonElement>('button')!;
  if (button.disabled) return;
  button.disabled = true;
  try {
    const current = servers.find(server => server.config.id === selected);
    if (form.getAttribute('id') === 'mcp-config') {
      let args: unknown = [], env: unknown = {};
      if (fields.get('transport') === 'stdio') {
        try { args = JSON.parse(String(fields.get('args'))); env = JSON.parse(String(fields.get('env'))); }
        catch { throw Error(err('mcp_config')); }
      }
      const config = Object.fromEntries(fields);
      await api('mcp', { action: 'save', config: { ...config, args, env, token: undefined },
        revision: current?.config.revision ?? '', ...(fields.get('token') ? { token: fields.get('token') } : {}) });
      selected = String(fields.get('id'));
      tools = [];
    } else {
      if (!current) throw Error(err('mcp_missing'));
      const names = fields.getAll('tools').map(String);
      if (!names.length || names.length > 8) throw Error(t('mcpToolsHelp'));
      const previous = getOver().plugins.find(plugin => plugin.manifest.tools.length === names.length &&
        plugin.manifest.tools.every(tool => tool.mcp?.server === selected && names.includes(tool.mcp.tool)));
      await api('mcp', { action: 'install', id: selected, revision: current.config.revision, tools: names,
        fingerprints: Object.fromEntries(tools.map(tool => [tool.name, tool.fingerprint])), pluginRevision: previous?.revision });
      await reload();
    }
    if (modal.open && form.isConnected) await mcpManager();
    toast(t('saved'));
  } finally { button.disabled = false; }
}
