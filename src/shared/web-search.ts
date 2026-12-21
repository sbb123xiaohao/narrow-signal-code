export const webSearchToolId = 'nuvora-web-search';

export const searchServices = {
  chatgpt: 'ChatGPT',
  exa: 'Exa',
  brave: 'Brave Search',
} as const;

export type SearchService = keyof typeof searchServices;
export type SearchChoice = 'auto' | Exclude<SearchService, 'chatgpt'>;
export interface SearchSettings {
  choice: SearchChoice;
  active?: SearchService;
  hasBraveKey: boolean;
  persistent: boolean;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export function searchServiceName(target?: string | null) {
  const service = target?.startsWith('web:') ? target.slice(4) : '';
  if (Object.hasOwn(searchServices, service)) return searchServices[service as SearchService];
}

export function resultUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x1f\x7f]/.test(value)) return;
  const url = URL.parse(value);
  if (url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url;
}
