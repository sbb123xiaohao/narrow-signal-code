import pocketCat from '../../docs/examples/pocket-cat.json' with {type: 'json'};
import { err, t } from '../web/i18n.js';
import { api, core, modal, toast } from '../web/ui.js';
import { getOver, getProject, getView } from '../web/state.js';
import { confirmDialog, paintSettings, pickFile } from '../web/modals.js';
import {
  buildOpenClawLink,
  changePlugin,
  choosePluginTheme,
  confirmClawRemoval,
  editImportedPlugin,
  exportPlugin,
  generatePlugin,
  installImportedPlugin,
  openClawCommand,
  openClawManager,
  pluginEditor,
  pluginManager,
  reviewImportedPlugin,
  savePlugin,
  showNodeExample,
  showOpenClawLink,
  showPluginExample,
  showRuntimeExample,
} from '../web/plugins.js';
import { backToPluginCatalog, morePlugins, openPluginCatalog, reviewCatalogEntry } from '../web/plugin-catalog.js';
import { pluginManifestLimit } from '../shared/plugins.js';
import type { Conversation } from './conversation.js';
import { mcpAction, saveMcpForm } from '../web/mcp.js';
import { showPluginFolders, reviewFolderPlugin } from '../web/plugin-folders.js';
import { isMediaSlot, removePluginMedia } from '../web/appearance.js';
import { editCustomization, saveCustomization, updateCustomizationMedia } from '../web/plugin-customization.js';

export function createPluginFeatures({
  conversation,
  reload: load,
  reloadSession: sessionUpdate,
}: {
  conversation: Conversation;
  reload(): Promise<void>;
  reloadSession(): Promise<void>;
}) {
  async function action(act: string, val: string, el?: HTMLElement) {
    if (act === 'plugin-folders') { await showPluginFolders(); return; }
    if (act === 'plugin-folder-review') { reviewFolderPlugin(val); return; }
    if (act.startsWith('mcp-')) { await mcpAction(act,val,conversation.attachFiles); return; }
    if (act === 'plugin-list') {
      pluginManager();
      return;
    }
    if (act === 'plugin-catalog' || act === 'plugin-catalog-refresh') {
      const sources = document.querySelector<HTMLDetailsElement>('#plugin-catalog-sources');
      await openPluginCatalog(getProject().id, Boolean(sources?.open));
      return;
    }
    if (act === 'plugin-catalog-back') {
      backToPluginCatalog();
      return;
    }
    if (act === 'plugin-catalog-more') {
      morePlugins();
      return;
    }
    if (act === 'plugin-catalog-review' && el instanceof HTMLButtonElement) {
      await reviewCatalogEntry(val, el);
      return;
    }
    if (act === 'plugin-catalog-confirm' && el instanceof HTMLButtonElement) {
      el.disabled = true;
      try {
        await api('plugin/catalog', { action: 'confirm', ticket: val });
        await load();
        if (modal.open && el.isConnected) await openPluginCatalog(getProject().id);
        toast(t('saved'));
      } finally {
        el.disabled = false;
      }
      return;
    }
    if (act === 'plugin-catalog-remove' && el instanceof HTMLButtonElement) {
      el.disabled = true;
      try {
        await api('plugin/catalog', { action: 'source-remove', source: val });
        if (modal.open && el.isConnected) await openPluginCatalog(getProject().id, true);
      } finally {
        el.disabled = false;
      }
      return;
    }
    if (act === 'plugin-create') {
      pluginEditor();
      return;
    }
    if (act === 'plugin-customize') {
      const row = val ? getOver().plugins.find(plugin => plugin.manifest.id === val) : undefined;
      if (val && !row) throw Error(err('plugin_changed'));
      await editCustomization(row);
      return;
    }
    if ((act === 'plugin-customization-upload' || act === 'plugin-customization-remove-media') && isMediaSlot(val)) {
      if (await updateCustomizationMedia(val, act === 'plugin-customization-upload')) await load();
      return;
    }
    if (act === 'plugin-runtime-example') {
      showRuntimeExample();
      return;
    }
    if (act === 'plugin-example' || act === 'theme-example') {
      showPluginExample(act === 'theme-example');
      return;
    }
    if (act === 'plugin-node-example') {
      showNodeExample();
      return;
    }
    if (act === 'plugin-export') {
      exportPlugin(val);
      return;
    }
    if (act === 'plugin-components-apply' || act === 'plugin-components-reset') {
      const row = getOver().plugins.find(plugin => plugin.manifest.id === val);
      if (!row) throw Error(err('plugin_changed'));
      await api('plugin', {action:act.slice('plugin-'.length), id:val, revision:row.revision});
      await load();
      if (modal.open && el?.isConnected) pluginManager();
      return;
    }
    if (act === 'plugin-theme') {
      await choosePluginTheme(val);
      await load();
      if (modal.open && el?.isConnected) pluginManager();
      return;
    }
    if (act === 'plugin-config') {
      const row = getOver().plugins.find((p) => p.manifest.id === val);
      if (!row) throw Error(err('plugin_changed'));
      pluginEditor(row);
      return;
    }
    if (act === 'plugin-import' || act === 'plugin-pet-example') {
      const target = {core, project:getProject().id};
      const current = () => modal.open && Boolean(el?.isConnected) && core === target.core && getProject().id === target.project;
      if (act === 'plugin-pet-example') {
        await reviewImportedPlugin(JSON.stringify(pocketCat), current);
        return;
      }
      const file = (await pickFile('.json,application/json'))[0];
      if (!file || !current()) return;
      if (file.size > pluginManifestLimit) throw Error(err('plugin_manifest', '64 KB'));
      const source = await file.text();
      if (current()) await reviewImportedPlugin(source, current);
      return;
    }
    if (act === 'plugin-import-editor') {
      editImportedPlugin();
      return;
    }
    if (act === 'plugin-remove-ask') {
      confirmDialog('plugin-remove', t('remove'), t('pluginRemoveConfirm') + ' · ' + val, val);
      return;
    }
    if (act === 'plugin-enable' || act === 'plugin-disable' || act === 'plugin-remove') {
      const owner = {core, project:getProject().id, id:val};
      const button = el instanceof HTMLButtonElement ? el : undefined;
      const preferences = !!button?.closest('.preferences-content');
      if (button) button.disabled = true;
      try {
        await changePlugin(val, act === 'plugin-enable' ? 'enable' : act === 'plugin-disable' ? 'disable' : 'remove');
        if (act === 'plugin-remove') await removePluginMedia(owner).catch(() => {});
        if (core !== owner.core || getProject().id !== owner.project) return;
        await load();
        if (!modal.open || (button && !button.isConnected)) return;
        if (preferences) paintSettings();
        else pluginManager();
        const next = act === 'plugin-enable' ? 'plugin-disable' : 'plugin-enable';
        modal.querySelector<HTMLButtonElement>(`[data-act="${next}"][data-v="${CSS.escape(val)}"]`)?.focus();
      } finally { if (button) button.disabled = false; }
      return;
    }
    if (act === 'plugin-approve' || act === 'plugin-reject') {
      const box = el?.closest('details');
      box?.querySelectorAll('button').forEach((button) => {
        button.disabled = true;
      });
      try {
        await api('plugin/call', {
          session: getView().session.id,
          id: val,
          action: act === 'plugin-approve' ? 'approve' : 'reject',
        });
        await sessionUpdate();
        const result = document.getElementById('call-' + val) as HTMLDetailsElement | null;
        if (result) result.open = true;
      } finally {
        box?.querySelectorAll('button').forEach((button) => {
          button.disabled = false;
        });
      }
      return;
    }
    if (act === 'plugin-continue') {
      conversation.continueTool(val);
      document.getElementById('prompt')?.focus();
      return;
    }
    if (act === 'plugin-claw' || act === 'claw-list') {
      await openClawManager(getProject().id, act === 'claw-list');
      return;
    }
    if (act === 'claw-create-link') {
      showOpenClawLink();
      return;
    }
    if (act === 'claw-remove-ask') {
      await confirmClawRemoval(val);
      return;
    }
    if (act === 'claw-install-reviewed') {
      const result = await openClawCommand('install-reviewed', val);
      if (result.detail) toast(result.detail.slice(-230));
      if (modal.open) await openClawManager(getProject().id, true);
      return;
    }
    if (act === 'claw-enable' || act === 'claw-disable' || act === 'claw-remove') {
      const result = await openClawCommand(act.slice(5), val);
      if (result.detail) toast(result.detail.slice(-230));
      if (modal.open) await openClawManager(getProject().id, true);
      return;
    }
  }

  async function submit(form: HTMLFormElement, d: FormData, submitter?: HTMLElement | null) {
    if ((form.getAttribute('id')??'').startsWith('mcp-')) { await saveMcpForm(form,d,load); return; }
    const formId = form.getAttribute('id'),
      fields = Object.fromEntries(d);
    if (formId === 'plugin-import-install') {
      if (await installImportedPlugin(form)) {
        await load();
        if (modal.open && form.isConnected) pluginManager();
        toast(t('saved'));
      }
      return;
    }
    if (formId === 'plugin-customization-form') {
      const id = await saveCustomization(form, d, submitter instanceof HTMLButtonElement && submitter.value === 'apply');
      if (!id) return;
      await load();
      if (modal.open && form.isConnected) {
        const row = getOver().plugins.find(plugin => plugin.manifest.id === id);
        if (row) await editCustomization(row);
      }
      toast(t('saved'));
      return;
    }
    if (formId === 'plugin-draft') {
      await generatePlugin(form, d);
      return;
    }
    if (formId === 'plugin-catalog-source-form') {
      const button = form.querySelector('button')!;
      if (button.disabled) return;
      button.disabled = true;
      try {
        await api('plugin/catalog', { action: 'source-add', name: d.get('name'), url: d.get('url') });
        if (modal.open && form.isConnected) await openPluginCatalog(getProject().id, true);
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (formId === 'plugin-save') {
      const show = await savePlugin(form, d);
      await load();
      if (show && modal.open && form.isConnected) pluginManager();
      return;
    }
    if (formId === 'claw-link') {
      buildOpenClawLink(d);
      return;
    }
    if (formId === 'claw-gateway') {
      await api('openclaw/gateway', fields);
      if (form.isConnected && modal.open) await openClawManager(getProject().id);
      toast(t('saved'));
      return;
    }
    if (formId === 'claw-install') {
      const button = form.querySelector('button')!;
      const source = String(d.get('source')).trim();
      if (
        source.startsWith('npm:') ||
        source.startsWith('npm-pack:') ||
        source.startsWith('/') ||
        /^[A-Za-z]:[\\/]|^\\\\/.test(source)
      ) {
        confirmDialog('claw-install-reviewed', t('clawInstall'), t('clawTrustSource') + '\n\n' + source, source);
        return;
      }
      button.disabled = true;
      button.textContent = t('processing');
      try {
        await openClawCommand('install', source);
        if (modal.open && form.isConnected) await openClawManager(getProject().id, true);
      } finally {
        button.disabled = false;
        button.textContent = t('clawInstall');
      }
      return;
    }
  }

  return { action, submit };
}
