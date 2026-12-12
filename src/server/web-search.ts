import { Problem } from '../shared/contracts.js';
import type { InstalledPlugin, PluginArguments } from '../shared/plugins.js';
import { redactSensitiveText } from '../shared/permissions.js';

export const webSearchTool: InstalledPlugin = {
  enabled: true,
  revision: 'builtin-web-search-1',
  manifest: {
    format: 'nuvora-plugin-v1', id: 'nuvora-web-search', name: 'Web search', version: '1.0.0',
    description: 'Search the public web with Brave Search using a short, public query.',
    modes: ['chat', 'plan', 'build'],
    tools: [{
      id: 'search',
      description: 'Find public web pages. Send only a short public search query. Keep project contents, attachments and credentials out of the query.',
      parameters: {query: { type: 'string', description: 'Public search terms', required: true }},
      files: 'none', code: '',
    }],
  },
};

const searchUrl = 'https://api.search.brave.com/res/v1/web/search';
const responseLimit = 256 * 1024;

export function webSearchAvailable() {
  return Boolean(process.env.BRAVE_SEARCH_API_KEY?.trim());
}

export function publicSearchQuery(args: PluginArguments) {
  if (Object.keys(args).length !== 1 || typeof args.query !== 'string') return;
  const query = args.query.trim();
  if (!query || Array.from(query).length > 200 || /[\u0000-\u001f\u007f]/.test(query) ||
      redactSensitiveText(query) !== query) return;
  return query;
}

async function readResults(response: Response) {
  if (!response.body) throw new Problem(502, 'web_search_failed');
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.length;
      if (bytes > responseLimit) {
        await reader.cancel();
        throw new Problem(502, 'web_search_failed');
      }
      parts.push(chunk.value);
    }
  } finally { reader.releaseLock(); }

  const data = JSON.parse(Buffer.concat(parts).toString('utf8')) as {
    type?: unknown;
    web?: { results?: unknown };
  };
  if (data?.type !== 'search' || (data.web && !Array.isArray(data.web.results))) {
    throw new Problem(502, 'web_search_failed');
  }
  const rows = Array.isArray(data.web?.results) ? data.web.results : [];
  return rows.slice(0, 5).flatMap(row => {
    if (!row || typeof row.title !== 'string' || typeof row.url !== 'string' || row.url.length > 2048) return [];
    const url = URL.parse(row.url);
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return [];
    const plain = (value: string, size: number) => value.replace(/<\/?(?:strong|em|b)>/gi, '').slice(0, size);
    return [{ title: plain(row.title, 220), url: url.href,
      snippet: typeof row.description === 'string' ? plain(row.description, 650) : '' }];
  });
}

export async function runWebSearch(args: PluginArguments, signal?: AbortSignal) {
  const query = publicSearchQuery(args);
  const token = process.env.BRAVE_SEARCH_API_KEY?.trim();
  if (!query || !token) throw new Problem(400, 'web_search_unavailable');

  try {
    const deadline = AbortSignal.timeout(12_000);
    const response = await fetch(searchUrl, {
      method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      headers: {Accept: 'application/json', 'Content-Type': 'application/json', 'X-Subscription-Token': token},
      body: JSON.stringify({ q: query, count: 5, result_filter: ['web'], text_decorations: false }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Problem(502, 'web_search_failed');
    }
    return { provider: 'Brave Search', results: await readResults(response) };
  } catch {
    throw new Problem(502, signal?.aborted ? 'tool_cancelled' : 'web_search_failed');
  }
}
