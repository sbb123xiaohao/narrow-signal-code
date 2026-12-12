import type {Kind} from './contracts.js';

export interface CatalogModel {
  id: string;
  name: string;
  context?: number;
  rates?: [input: number, output: number];
  deprecated?: boolean;
}
export interface CatalogProvider {
  id: string;
  name: string;
  connection?: {kind: Exclude<Kind,'opencode'>;base: string};
  models: CatalogModel[];
}
export interface ModelCatalog {
  updated: string;
  providers: CatalogProvider[];
}
