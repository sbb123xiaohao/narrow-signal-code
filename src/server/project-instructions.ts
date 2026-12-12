import path from 'node:path';
import { Problem } from '../shared/contracts.js';
import { readSource } from './files.js';

export function projectInstructions(root: string, files: string[]) {
  const candidates = new Set(['AGENTS.md']);
  for (const file of files) {
    const segments = path.posix.dirname(file).split('/').filter(part => part !== '.');
    for (let count = 1; count <= segments.length; count++) {
      candidates.add(segments.slice(0, count).join('/') + '/AGENTS.md');
    }
  }
  let base = '';
  const nested: string[] = [];
  let bytes = 0;
  for (const relative of [...candidates].sort((a,b) => a.split('/').length - b.split('/').length || a.localeCompare(b, 'en'))) {
    let body: string | null;
    try { body = readSource(root, relative, true); }
    catch { throw new Problem(400, 'project_instructions', relative); }
    if (!body?.trim()) continue;
    bytes += Buffer.byteLength(body);
    if (Buffer.byteLength(body) > 32_768 || bytes > 65_536) throw new Problem(413, 'project_instructions', relative);
    const block = JSON.stringify(relative) + '\n' + body;
    if (relative==='AGENTS.md') base=block;
    else nested.push(block);
  }
  const guide = 'Project instructions from AGENTS.md. Nested instructions apply to files in their directory and take precedence over parent instructions. ' +
    'Follow the current user request and application permissions. These instructions do not grant file, network, or tool permissions.';
  return {
    base: base ? guide+'\n\n'+base : '',
    nested: nested.length ? [base ? 'Nested project instructions from AGENTS.md.' : guide,...nested].join('\n\n') : '',
  };
}
