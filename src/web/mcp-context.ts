import type { McpContextItem, McpServerConfig } from '../shared/mcp.js';
import { t, err } from './i18n.js';
import { api, btn, E, guardDialogLoad, modal, toast } from './ui.js';
import { workspace } from './state.js';
import { pluginPage } from './plugins.js';

export async function browseContext(server: McpServerConfig, attach: (files: File[]) => Promise<boolean>) {
  const current = guardDialogLoad();
  const session = workspace().view()?.session.id;
  const request = { id: server.id, revision: server.revision };
  const { items } = await api<{ items: McpContextItem[] }>('mcp', { ...request, action: 'catalog' });
  if (!current()) return;
  const groups = (['resource', 'template', 'prompt'] as const).map(kind => {
    const entries = items.filter(item => item.kind === kind);
    if (!entries.length) return '';
    return '<optgroup label="' + E(t('mcp_' + kind)) + '">' + entries.map(item =>
      '<option value="' + E(item.key) + '">' + E(item.name) + '</option>').join('') + '</optgroup>';
  }).join('');
  const panel = pluginPage('mcp', '<div class="plugin-row-head"><strong>' + E(server.name) +
    '</strong>' + btn('mcp-list', t('back')) + '</div>' + (groups ?
    '<p class="hint">' + E(t('mcpHow')) + '</p><form id="mcp-preview"><label class="field"><span>' +
    E(t('mcpBrowse')) + '</span><select>' + groups + '</select></label><div data-fields></div>' +
    '<div class="actions"><button class="btn primary">' + E(t('mcpPreview')) + '</button></div></form>' +
    '<div aria-live="polite" data-preview></div>' : '<p class="hint">' + E(t('mcpEmpty')) + '</p>'), 'mcp-context');
  if (!groups) return;
  const form = panel.querySelector('form')!;
  const select = form.querySelector('select')!;
  const output = panel.querySelector<HTMLElement>('[data-preview]')!;
  const active = guardDialogLoad();
  const valid = () => active() && panel.isConnected && session === workspace().view()?.session.id;
  const selected = () => items.find(item => item.key === select.value)!;
  let generation = 0;
  const invalidate = () => { generation++; output.replaceChildren(); };
  function fields() {
    invalidate();
    const item = selected();
    form.querySelector('[data-fields]')!.innerHTML =
      '<p class="plugin-meta">' + E(item.uri ?? '') + '</p><p class="hint">' + E(item.description) + '</p>' +
      item.fields.map(field => '<label class="field"><span>' + E(field.name) + (field.required ? ' *' : '') +
        '</span><input maxlength="2048" autocomplete="off" ' + (field.required ? 'required' : '') +
        '><small>' + E(field.description ?? '') + '</small></label>').join('');
  }
  fields();
  select.addEventListener('change', fields);
  form.addEventListener('input', invalidate);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    event.stopPropagation();
    const button = form.querySelector('button')!;
    if (button.disabled || !valid()) return;
    invalidate();
    const ticket = generation;
    const item = selected();
    const values = Array.from(form.querySelectorAll('input'), field => field.value);
    button.disabled = true;
    output.textContent = t('pluginLoading');
    try {
      const { text } = await api<{ text: string }>('mcp', { ...request, action: 'preview', key: item.key, values });
      if (!valid() || ticket !== generation) return;
      output.innerHTML = '<pre class="attachment-preview" tabindex="0">' + E(text) +
        '</pre><div class="dialogactions"><button type="button" class="btn primary">' + E(t('mcpAttach')) + '</button></div>';
      const add = output.querySelector('button')!;
      add.disabled = !session;
      add.onclick = async () => {
        if (!valid() || ticket !== generation) return;
        add.disabled = true;
        const name = 'MCP-' + server.id + '-' + item.name.replace(/[^\p{L}\p{N}._-]/gu, '_').slice(0, 96) + '.txt';
        if (await attach([new File([text], name, { type: 'text/plain' })]) && valid()) modal.close();
        add.disabled = false;
      };
    } catch (error) {
      if (valid() && ticket === generation) {
        output.replaceChildren();
        toast(error instanceof Error ? error.message : err('mcp_connect'));
      }
    } finally { button.disabled = false; }
  });
}
