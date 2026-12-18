import type {Mode} from './contracts.js';
import type {PluginManifest} from './plugins.js';

export const catalogFormat='nuvora-catalog-v1';
export const builtinCatalogId='builtin';
export const pluginKinds=['tool','theme','combined','skill'] as const;
export type PluginKind=typeof pluginKinds[number];
export type CatalogStatus='available'|'installed'|'update'|'incompatible'|'other-source'|'newer-installed'|'reissued';

export interface CatalogSource {
  id:string;
  name:string;
  url:string|null;
}

export interface CatalogEntry {
  id:string;
  version:string;
  name:string;
  description:string;
  modes:Mode[];
  kind:PluginKind;
  selectedFiles:boolean;
  nodeTools?:boolean;
  workspaceFiles?:boolean;
  sha256:string;
}

export interface CatalogListing extends CatalogEntry {
  source:string;
  status:CatalogStatus;
  installedVersion:string|null;
}

export interface PluginCatalogListing {
  sources:CatalogSource[];
  entries:CatalogListing[];
  issues:{source:string;code:string}[];
}

export interface PluginCatalogReview {
  ticket:string;
  source:CatalogSource;
  sha256:string;
  manifest:PluginManifest;
  previous:PluginManifest|null;
}

export function pluginKind(manifest:PluginManifest):PluginKind {
  if(!manifest.theme&&!manifest.customization)return manifest.tools.length||manifest.runtime||manifest.pages?'tool':'skill';
  return manifest.tools.length||manifest.runtime||manifest.pages?'combined':'theme';
}
