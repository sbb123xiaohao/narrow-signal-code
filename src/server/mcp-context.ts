import { randomUUID } from 'node:crypto';
import { UriTemplate, type Client } from '@modelcontextprotocol/client';
import { Problem } from '../shared/contracts.js';
import { documentTextLimit } from '../shared/documents.js';
import type { McpContextItem } from '../shared/mcp.js';

// Keys refer only to the catalog for this live connection. Never accept a raw
// URI, prompt name or URI template from the renderer.
export async function listContext(client: Client, signal?: AbortSignal) {
  const capabilities = client.getServerCapabilities();
  const items: McpContextItem[] = [];
  const options = { timeout: 15_000, signal, cacheMode: 'bypass' as const };
  function add(item: Omit<McpContextItem, 'key'>) {
    if (items.length >= 256 || item.name.length > 256 || (item.uri?.length ?? 0) > 2048 ||
        item.fields.length > 32 || item.fields.some(field => !field.name || field.name.length > 128) ||
        new Set(item.fields.map(field => field.name)).size !== item.fields.length) throw new Problem(502, 'mcp_output');
    items.push({ ...item, key: randomUUID() });
  }
  if (capabilities?.resources) {
    const resources = await client.listResources({}, options);
    for (const r of resources.resources) add({ kind: 'resource', name: r.name, uri: r.uri,
      description: (r.description ?? '').slice(0, 320), fields: [] });
    const templates = await client.listResourceTemplates({}, options);
    for (const r of templates.resourceTemplates) add({ kind: 'template', name: r.name, uri: r.uriTemplate,
      description: (r.description ?? '').slice(0, 320),
      fields: [...new Set(new UriTemplate(r.uriTemplate).variableNames)].map(name => ({ name })) });
  }
  if (capabilities?.prompts) {
    const prompts = await client.listPrompts({}, options);
    for (const p of prompts.prompts) add({ kind: 'prompt', name: p.name, description: (p.description ?? '').slice(0, 320),
      fields: (p.arguments ?? []).map(a => ({ name: a.name, description: a.description?.slice(0, 160), required: a.required })) });
  }
  return items;
}

export async function previewContext(client: Client, item: McpContextItem, input: unknown, signal?: AbortSignal) {
  if (!Array.isArray(input) || input.length !== item.fields.length ||
      input.some((value, i) => typeof value !== 'string' || value.length > 2048 ||
        value.includes('\0') || (item.fields[i].required && !value.trim()))) throw new Problem(400, 'mcp_arguments');
  const args: Record<string, string> = Object.create(null);
  item.fields.forEach(({ name }, i) => { if (input[i]) args[name] = input[i]; });
  const options = { timeout: 15_000, signal };
  const plain = (value: unknown) => {
    if (typeof value !== 'string' || value.includes('\0')) throw new Problem(400, 'not_text');
    return value;
  };
  let text: string;
  if (item.kind === 'prompt') {
    const result = await client.getPrompt({ name: item.name, arguments: args }, options);
    text = result.messages.map(({ role, content }) => {
      if (content.type === 'text') return role + ': ' + plain(content.text);
      if (content.type === 'resource' && 'text' in content.resource) return role + ': ' + plain(content.resource.text);
      throw new Problem(400, 'not_text');
    }).join('\n\n');
  } else {
    const uri = item.kind === 'template' ? new UriTemplate(item.uri!).expand(args) : item.uri!;
    if (!uri || uri.length > 4096) throw new Problem(400, 'mcp_arguments');
    const result = await client.readResource({ uri }, { ...options, cacheMode: 'bypass' });
    text = result.contents.map(content => plain('text' in content ? content.text : undefined)).join('\n\n');
  }
  if (!text.trim()) throw new Problem(400, 'not_text');
  if (Buffer.byteLength(text) > documentTextLimit) throw new Problem(502, 'mcp_output');
  return { text };
}
