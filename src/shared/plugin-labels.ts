import type { PluginManifest } from './plugins.js';

// Capability labels describe the manifest without granting or selecting anything.
export function pluginLabels(plugin: PluginManifest, translate: (key: string) => string) {
  const keys = [];
  if (plugin.tools.length) keys.push('pluginCatalogTool');
  if (plugin.skills?.length) keys.push('skills');
  if (plugin.runtime) keys.push('runtimeComponents');
  if (plugin.pages) keys.push('pluginPages');
  if (plugin.titlebar) keys.push('pluginTitlebar');
  if (plugin.customization?.components && Object.keys(plugin.customization.components).length) keys.push('pluginWidgets');
  if (plugin.theme || (plugin.customization && Object.keys(plugin.customization)
    .some(key => !['api','permission','components'].includes(key)))) keys.push('appearance');
  return keys.map(translate).join(' · ');
}
