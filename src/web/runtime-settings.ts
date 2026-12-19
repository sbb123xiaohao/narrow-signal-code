import { availableRuntimeKinds, isServiceKind, supportsRuntime, type RuntimeKind } from '../shared/runtime-components.js';
import { t } from './i18n.js';
import { getOver } from './state.js';
import { api, btn, core, E, opts } from './ui.js';

const enabledKinds = () => availableRuntimeKinds(getOver().plugins.filter(row => row.enabled).map(row => row.manifest));
export const runtimeOptions = () => enabledKinds().filter(kind => supportsRuntime(core, kind));

export function runtimeLabel(kind: RuntimeKind) {
  return isServiceKind(kind) ? t('runtimeService') + ' · ' + kind.slice(8) : t('runtimeKind.' + kind);
}

export function runtimeSettings() {
  const overview = getOver();
  return `<form id="runtime-components-form" class="preferences-form">
    <div class="preferences-page-heading"><h3>${E(t('runtimeComponents'))}</h3></div>
    <p class="hint">${E(t('runtimeDefaultHelp'))}</p>
    <section class="preferences-section">
      ${runtimeOptions().map(kind => {
        const service = isServiceKind(kind);
        const choices: string[][] = overview.plugins
          .filter(plugin => plugin.enabled && plugin.manifest.runtime?.[kind])
          .map(plugin => {
            const provider = plugin.manifest.runtime![kind]!;
            const details = [
              'targets' in provider && provider.targets?.join(', '),
              'protocol' in provider && provider.protocol,
              'uses' in provider && provider.uses?.join(', '),
            ];
            return [plugin.manifest.id, [plugin.manifest.name, ...details].filter(Boolean).join(' · ')];
          });
        return `<label class="preference-row preference-select">
          <span class="preference-label"><strong>${E(runtimeLabel(kind))}</strong><small>${E(t(service ? 'runtimeServiceHelp' : 'runtimeHelp.' + kind))}</small></span>
          <select name="${kind}">${opts([['', t(service ? 'runtimeUnbound' : 'runtimeDefault')], ...choices], overview.runtimePlugins?.[kind] ?? '')}</select>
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
  const fields = enabledKinds().filter(kind => reset || (data.has(kind) &&
    String(data.get(kind)) !== (overview.runtimePlugins?.[kind] ?? '')));
  await api('plugin/runtime', {selections:Object.fromEntries(fields.map(kind => [kind, selection(kind)]))});
}
