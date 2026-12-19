import readline from 'node:readline';
import fs from 'node:fs';

if (process.argv[2]) fs.appendFileSync(process.argv[2], 'started\n');
const tools = [
  { name: 'echo', description: 'Return nested values.', inputSchema: {
    type: 'object', properties: { values: { type: 'array', items: { type: 'object', properties: {
      label: { type: 'string' },
    }, required: ['label'], additionalProperties: false } } }, required: ['values'], additionalProperties: false,
  } },
  { name: 'fail', description: 'Report an error.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'wait', description: 'Wait for cancellation.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
];
for await (const line of readline.createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  let result;
  if (request.method === 'initialize') result = { protocolVersion: '2025-11-25', serverInfo: { name: 'fixture', version: '1.0.0' }, capabilities: {
    ...(process.argv[3] === 'context-only' ? {} : { tools: {} }), resources: {}, prompts: {} } };
  if (request.method === 'resources/list') result = request.params?.cursor === 'two'
    ? { resources: [{ name: 'Binary', uri: 'fixture://binary' }] }
    : { resources: [{ name: 'Guide', uri: 'fixture://guide' }], nextCursor: 'two' };
  if (request.method === 'resources/templates/list') result = { resourceTemplates: [{ name: 'Page', uriTemplate: 'fixture://pages/{id}' }] };
  if (request.method === 'resources/read') {
    const { uri } = request.params;
    if (uri === 'fixture://pages/wait' && process.argv[2]) {
      fs.writeFileSync(process.argv[2]+'.reading','waiting');
      continue;
    }
    result = { contents: [uri === 'fixture://binary' ? { uri, blob: 'AA==' } : { uri, text: 'Read ' + uri }] };
    if (uri === 'fixture://pages/big') result.contents[0].text = 'x'.repeat(131073);
  }
  if (request.method === 'prompts/list') result = { prompts: [{ name: 'Review', arguments: [{ name: 'topic', required: true }] }] };
  if (request.method === 'prompts/get') result = { messages: [{ role: 'user', content: { type: 'text', text: 'Review ' + request.params.arguments.topic } }] };
  if (request.method === 'tools/list') result = { tools };
  if (request.method === 'tools/call') {
    if (request.params.name === 'wait') continue;
    result = request.params.name === 'fail'
      ? { isError: true, content: [{ type: 'text', text: 'Fixture failure details' }] }
      : { content: [{ type: 'text', text: JSON.stringify(request.params.arguments) }] };
  }
  const response = result === undefined
    ? { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } }
    : { jsonrpc: '2.0', id: request.id, result };
  process.stdout.write(JSON.stringify(response) + '\n');
}
