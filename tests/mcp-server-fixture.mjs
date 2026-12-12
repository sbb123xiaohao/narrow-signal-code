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
  if (request.method === 'initialize') result = { protocolVersion: '2025-11-25', serverInfo: { name: 'fixture', version: '1.0.0' }, capabilities: { tools: {} } };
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
