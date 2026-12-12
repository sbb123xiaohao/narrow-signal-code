import { Problem } from '../shared/contracts.js';
import type { InstalledPlugin } from '../shared/plugins.js';
import { readSource, scan } from './files.js';

export const workChecks: InstalledPlugin = {
  enabled: true,
  revision: 'builtin-work-checks-1',
  manifest: {
    format: 'nuvora-plugin-v1', id: 'nuvora-project-checks', name: 'Narrow Signal Work', version: '1.0.0',
    description: 'Reviewed local project checks. They never execute project code.', modes: ['plan', 'build'],
    tools: [
      {id: 'project-summary', description: 'Count indexed files and show the current Git branch.', parameters: {}, files: 'none', code: ''},
      {id: 'package-scripts', description: 'List script names from the project root package.json without executing or reading their command values.', parameters: {}, files: 'none', code: ''},
      {id: 'file-metrics', description: 'Count UTF-8 bytes and lines in the files attached to this turn.', parameters: {}, files: 'selected', code: ''},
    ],
  },
};

export function runWorkCheck(root: string, tool: string, files: {path:string;text:string}[]) {
  if (tool === 'project-summary') {
    const index = scan(root);
    return { files: index.files.length, branch: index.branch, truncated: index.truncated };
  }
  if (tool === 'file-metrics') {
    return {files: files.map(({path,text})=>({path, bytes:Buffer.byteLength(text), lines:text?text.split(/\r?\n/).length:0}))};
  }
  if (tool !== 'package-scripts') throw new Problem(409,'plugin_changed');
  const text = readSource(root, 'package.json', true);
  if (text === null) return { present: false, scripts: [] };
  let scripts: unknown;
  try { scripts = JSON.parse(text.replace(/^\uFEFF/,''))?.scripts; }
  catch { throw new Problem(422,'invalid_input','package.json'); }
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return { present: true, scripts: [] };
  const names=Object.keys(scripts).filter(name=>name.length<=160&&typeof (scripts as Record<string,unknown>)[name]==='string').sort();
  return { present: true, scripts: names.slice(0,80), truncated:names.length>80 };
}
