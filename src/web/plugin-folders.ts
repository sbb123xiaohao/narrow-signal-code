import { t, err } from './i18n.js';
import { api, btn, E, modal } from './ui.js';
import { getOver, getProject, workspace } from './state.js';
import { manifestSource, pluginEditor, pluginPage } from './plugins.js';
import type { PluginFolderListing } from '../shared/plugins.js';

let listing: PluginFolderListing | undefined;
let project = '';
const folderLabel = (id: 'user' | 'project') => t(id === 'user' ? 'pluginFolderUser' : 'pluginFolderProject');

function paint(data?: PluginFolderListing) {
  const directories = data?.directories.map(directory =>
    '<div class="catalog-source"><div><b>' + E(folderLabel(directory.id)) + '</b><small>' + E(directory.path) + '</small></div></div>',
  ).join('') ?? '';
  const issues = data?.issues.map(issue =>
    '<p class="hint" role="status">' + E(folderLabel(issue.directory)) +
    (issue.file ? ' · ' + E(issue.file) : '') + ' · ' + E(err(issue.code)) + '</p>',
  ).join('') ?? '';
  const rows = data?.entries.map((entry, index) => {
    const plugin = entry.manifest;
    const installed = getOver().plugins.find(current => current.manifest.id === plugin.id);
    const same = installed && JSON.stringify(installed.manifest) === JSON.stringify(plugin);
    const status = !entry.compatible ? t('pluginCatalogIncompatible') : same ? t('pluginCatalogInstalled') : '';
    const version = installed && !same ? installed.manifest.version + ' → ' + plugin.version : plugin.version;
    return '<article class="plugin-row"><div class="plugin-row-head"><div><h3>' + E(plugin.name) + '</h3>' +
      '<small>' + E(plugin.id) + ' · ' + E(version) + '</small></div><span>' + E(status) + '</span></div>' +
      '<p class="plugin-meta">' + E(folderLabel(entry.directory)) + ' · ' + E(entry.file) + '</p>' +
      '<p>' + E(plugin.description) + '</p>' +
      (plugin.tools.some(tool => tool.mcp || tool.openClaw) ? '<p class="hint">' + E(t('executionExternal')) + ' · ' + E(t('externalToolWarning')) + '</p>' : '') +
      (entry.compatible && !same ? '<div class="actions">' + btn('plugin-folder-review',
        t(installed ? 'pluginCatalogReviewUpdate' : 'pluginCatalogReviewInstall'), '', 'btn', String(index)) + '</div>' : '') +
      '</article>';
  }).join('') ?? '';
  return pluginPage('local',
    '<div class="actions">' + btn('plugin-folders', t('refresh'), 'refresh', 'btn') + '</div>' +
    '<p class="hint">' + E(t('pluginFolderHelp')) + '</p>' +
    '<div class="catalog-source-list">' + directories + '</div>' + issues +
    (data ? '<div class="plugin-list">' + (rows || '<div class="plugin-empty" role="status">' + E(t('pluginFolderEmpty')) + '</div>') + '</div>'
      : '<div class="plugin-empty plugin-loading" role="status"><span class="loading-dot" aria-hidden="true"></span>' +
        E(t('pluginLoading')) + '</div>'), 'plugin-folders');
}

export async function showPluginFolders() {
  const id = getProject().id;
  const panel = paint();
  const current = () => panel.isConnected && modal.open && workspace().boot()?.project?.id === id;
  const result = await api<PluginFolderListing>('plugin/folders').catch(error=>{
    if(current()){panel.querySelector('.plugin-loading')?.remove();throw error;}
  });
  if (!result || !current()) return;
  listing = result;
  project = id;
  paint(result);
}

export function reviewFolderPlugin(index: string) {
  if (project !== getProject().id || !/^\d+$/.test(index)) throw Error(err('plugin_changed'));
  const entry = listing?.entries[Number(index)];
  if (!entry?.compatible) throw Error(err('plugin_changed'));
  const installed = getOver().plugins.find(plugin => plugin.manifest.id === entry.manifest.id);
  pluginEditor(installed ? { ...installed, manifest: entry.manifest } : undefined, manifestSource(entry.manifest));
}
