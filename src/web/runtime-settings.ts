import { availableRuntimeKinds, isRuntimeKind, isServiceKind, supportsRuntime, type RuntimeKind } from '../shared/runtime-components.js';
import { t } from './i18n.js';
import { getOver } from './state.js';
import { api, btn, core, E, icon } from './ui.js';

const enabledKinds = () => availableRuntimeKinds(getOver().plugins.filter(row => row.enabled).map(row => row.manifest));
export const runtimeOptions = () => enabledKinds().filter(kind => supportsRuntime(core, kind));

export function runtimeLabel(kind: RuntimeKind) {
  return isServiceKind(kind) ? t('runtimeService') + ' · ' + kind.slice(8) : t('runtimeKind.' + kind);
}

export function runtimeSettings() {
  const overview = getOver();
  const kinds = runtimeOptions();
  const replacements = kinds.filter(kind => overview.plugins.some(plugin => plugin.enabled && plugin.manifest.runtime?.[kind]));
  const builtins = kinds.filter(kind => !replacements.includes(kind));
  return `<form id="runtime-components-form" class="preferences-form">
    <div class="preferences-page-heading"><h3>${E(t('runtimeComponents'))}</h3></div>
    <p class="hint">${E(t(replacements.length ? 'runtimeDefaultHelp' : 'runtimeBuiltinHelp'))}</p>
    <section class="preferences-section">
      ${replacements.map(kind => {
        const service = isServiceKind(kind);
        const active = overview.runtimePlugins?.[kind] ?? '';
        const choices = overview.plugins
          .filter(plugin => plugin.enabled && plugin.manifest.runtime?.[kind])
          .map(plugin => {
            const provider = plugin.manifest.runtime![kind]!;
            const details = [
              'targets' in provider && provider.targets?.join(', '),
              'protocol' in provider && provider.protocol,
              'uses' in provider && provider.uses?.join(', '),
            ];
            const label = [plugin.manifest.name, ...details].filter(Boolean).join(' · ');
            return `<option value="${E(plugin.manifest.id)}" data-revision="${E(plugin.revision)}"
              ${active === plugin.manifest.id ? 'selected' : ''}>${E(label)}</option>`;
          });
        return `<label class="preference-row preference-select">
          <span class="preference-label"><strong>${E(runtimeLabel(kind))}</strong><small>${E(t(service ? 'runtimeServiceHelp' : 'runtimeHelp.' + kind))}</small></span>
          <select name="${kind}">
            <option value="" ${active ? '' : 'selected'}>${E(t(service ? 'runtimeUnbound' : 'runtimeDefault'))}</option>
            ${choices.join('')}
          </select>
        </label>`;
      }).join('')}
      ${builtins.length ? `<div class="runtime-builtins">
        <h4>${icon('blocks',16)}${E(t('runtimeDefault'))}</h4>
        <ul>${builtins.map(kind => `<li tabindex="-1" data-runtime-kind="${kind}">${E(runtimeLabel(kind))}</li>`).join('')}</ul>
      </div>` : ''}
    </section>
    <footer class="preferences-save">
      ${btn('plugin-list',t('pluginManage'),'plugin','btn')}
      ${replacements.length ? `<button type="submit" class="btn" value="reset">${E(t('runtimeReset'))}</button>
      <button type="submit" class="btn primary">${E(t('save'))}</button>` : ''}
    </footer>
  </form>`;
}

export async function saveRuntimeSettings(form: HTMLFormElement, reset: boolean) {
  // The overview can refresh while this form stays open. Bind to the
  // choices the user actually saw, including the original provider version.
  const selections: Record<string, {id:string; revision:string} | null> = {};
  const expectedRevisions: Record<string, string | null> = {};
  for (const select of form.querySelectorAll('select')) {
    const kind = select.name;
    const previous = [...select.options].find(option => option.defaultSelected);
    const next = reset ? undefined : select.selectedOptions[0];
    if (!isRuntimeKind(kind) || previous?.value === (next?.value ?? '')) continue;
    expectedRevisions[kind] = previous?.dataset.revision ?? null;
    selections[kind] = next?.value ? {id: next.value, revision: next.dataset.revision ?? ''} : null;
  }
  await api('plugin/runtime', {selections, expectedRevisions});
}
