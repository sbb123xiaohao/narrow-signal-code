import { runtimeKinds, type RuntimeKind } from '../shared/runtime-components.js';
import { t } from './i18n.js';
import { getOver } from './state.js';
import { api, btn, E, opts } from './ui.js';

export function runtimeSettings() {
  const overview = getOver();
  return `<form id="runtime-components-form" class="preferences-form">
    <div class="preferences-page-heading"><h3>${E(t('runtimeComponents'))}</h3></div>
    <section class="preferences-section">
      ${runtimeKinds.map(kind => {
        const choices: string[][] = overview.plugins
          .filter(plugin => plugin.enabled && plugin.manifest.runtime?.[kind])
          .map(plugin => [plugin.manifest.id, plugin.manifest.name]);
        return `<label class="preference-row preference-select">
          <span class="preference-label"><strong>${E(t('runtimeKind.' + kind))}</strong><small>${E(t('runtimeHelp.' + kind))}</small></span>
          <select name="${kind}">${opts([['', t('runtimeDefault')], ...choices], overview.runtimePlugins?.[kind] ?? '')}</select>
        </label>`;
      }).join('')}
    </section>
    <footer class="preferences-save">
      ${btn('plugin-list',t('pluginManage'),'plugin','btn')}
      <button type="submit" class="btn" value="reset">${E(t('runtimeReset'))}</button>
      <button type="submit" class="btn primary">${E(t('save'))}</button>
    </footer>
  </form>`;
}

export async function saveRuntimeSettings(data: FormData, reset: boolean) {
  const overview = getOver();
  const selection = (kind: RuntimeKind) => {
    const id = reset ? '' : String(data.get(kind) ?? '');
    if (!id) return null;
    const row = overview.plugins.find(plugin => plugin.manifest.id === id);
    return {id, revision:row?.revision ?? ''};
  };
  await api('plugin/runtime', {selections:Object.fromEntries(runtimeKinds.map(kind => [kind, selection(kind)]))});
}
