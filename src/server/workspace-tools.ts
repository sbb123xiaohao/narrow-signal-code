import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { Problem } from '../shared/contracts.js';
import { lineDiff } from '../shared/line-diff.js';
import { workspaceOperations, type PluginArguments, type PluginManifest, type PluginParameter,
  type PluginTool, type WorkspaceOperation } from '../shared/plugins.js';
import { FILE_LIMIT, isWorkspacePath, readSource, scan } from './files.js';

function param(description: string, required = false, type: PluginParameter['type'] = 'string'): PluginParameter {
  return { type, required, description };
}
const file = param('Exact indexed project-relative file path, using /.', true);
const pattern = param('Optional case-sensitive project glob, e.g. src/**/*.ts. Supports *, ? and **.');
const cursor = param('Pass next from a previous page of the same query.');
const operations: Record<WorkspaceOperation, [string, Record<string, PluginParameter>]> = {
  'list-directory': ['List immediate files and folders in the project index.', {
    directory: param('Relative directory. Omit for the project root.'), cursor,
  }],
  'find-files': ['Find indexed file paths and byte sizes by glob.', { pattern: param('Case-sensitive project glob, e.g. src/**/*.ts. Supports *, ? and **.', true), cursor }],
  'read-lines': ['Read a page of numbered UTF-8 source lines. Follow next to continue.', {
    path: file, start: param('First line, starting at 1.', false, 'integer'),
    end: param('Last line, inclusive.', false, 'integer'), cursor,
  }],
  'search-text': ['Search project text for a literal string. Returns matching lines with path and line number.', {
    query: param('Literal text, 1–160 characters.', true), pattern, caseSensitive: param('Defaults to true.', false, 'boolean'), cursor,
  }],
  'list-symbols': ['Outline common JS, TS, Python, Go, Rust and similar declarations using line syntax. Approximate.', { path: file, cursor }],
  'find-references': ['Find lines containing a whole identifier, including declarations and comments. Lexical, not type-aware.', {
    name: param('Exact identifier.', true), pattern, cursor,
  }],
  'compare-files': ['Compare two UTF-8 files, showing removed and added lines with original or new line numbers.', {
    path: file, other: param('Second indexed project-relative path.', true), cursor,
  }],
};

// The host defines the schema and scope of each operation. A manifest may
// publish a subset or aliases but cannot supply code for privileged reads.
export function workspaceTool(workspace: WorkspaceOperation, id: string): PluginTool {
  const [description, parameters] = operations[workspace];
  return { id, files: 'workspace', workspace, description, parameters };
}

export const explorer: PluginManifest = {
  format: 'nuvora-plugin-v2', id: 'project-explorer', version: '1.0.0', name: 'Project Explorer · 项目探索',
  description: '只读浏览目录、查找文件、分段阅读、搜索文本、查找符号与引用、比较文件。Read and search indexed project files, including files outside the selected context.',
  modes: ['plan','build'], tools: workspaceOperations.map(op => workspaceTool(op, op)),
};

export const investigationLoop: PluginManifest = {
  format: 'nuvora-plugin-v1', id: 'investigation-loop', version: '1.0.0', name: 'Investigation Loop · 多步调查',
  description: '工具成功后继续调查，最多 4 次模型请求。启用后在功能组件中选择 Agent 循环。Continue after successful tools for up to four model requests. Select separately in Agent Loop.',
  modes: ['plan','build'], tools: [],
  runtime: { agentLoop: { maxSteps: 4, code: `
    if (args.step && (!args.previous.receipts.length || args.previous.receipts.some(r => r.status !== 'done')))
      return {action:'stop'};
    return {action:'model', instruction: args.step + 1 === args.maxSteps
      ? 'Finish now using recorded evidence. Do not request more tools. State any unresolved questions.'
      : 'Use selected tools as needed. Avoid repeating completed requests. Cite paths and line numbers where available.'};
  ` } },
};

const validPath = (value: unknown) => typeof value === 'string' && isWorkspacePath(value);
const validLine = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const validPattern = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 200 &&
  !/[\\:\x00-\x1f!{}[\]()]/.test(value) && value.split('/').every(part => part && part !== '.' && part !== '..') &&
  (value.match(/\*/g)?.length ?? 0) <= 8;

export function workspaceTarget(op: WorkspaceOperation, args: PluginArguments) {
  const { path, other, directory, pattern, query, name, cursor, start, end } = args;
  if (Object.entries(operations[op][1]).some(([key, param]) => param.required && args[key] === undefined)) return;
  if (cursor !== undefined && (typeof cursor !== 'string' || !/^\d{1,6}:\d{1,6}$/.test(cursor))) return;
  if (pattern !== undefined && !validPattern(pattern)) return;
  if (directory !== undefined && !validPath(directory)) return;
  if (path !== undefined && !validPath(path)) return;
  if (other !== undefined && !validPath(other)) return;
  if (start !== undefined && !validLine(start) || end !== undefined && !validLine(end) ||
      typeof start === 'number' && typeof end === 'number' && start > end) return;
  if (query !== undefined && (typeof query !== 'string' || !query.trim() || query.length > 160 || /[\r\n\0]/.test(query))) return;
  if (name !== undefined && (typeof name !== 'string' || !/^[$_\p{ID_Start}][$\p{ID_Continue}]{0,159}$/u.test(name))) return;
  return 'workspace:' + op + ':' + JSON.stringify(path ? [path, other].filter(Boolean) : [directory ?? pattern ?? '**']);
}

// Each response fits the existing QuickJS receipt budget, including JSON
// escaping. Cursors refer to a fresh, deterministic index on each request.
export async function runWorkspaceTool(root: string, op: WorkspaceOperation, args: PluginArguments, check: () => void) {
  if (!workspaceTarget(op, args)) throw new Problem(400, 'invalid_input');
  check();
  const index = scan(root);
  const files = index.files.filter(item => isWorkspacePath(item.path));
  const [first, offset] = String(args.cursor ?? '0:0').split(':').map(Number);
  const results: unknown[] = [];
  let bytes = 0, skipped = 0;
  // Receipts outlive the approval card. Include the request so multiple reads
  // in the same turn can still be attributed to the correct files.
  const page = (next?: string) => ({ request: args, results, next, skipped, indexTruncated: index.truncated });
  function add(item: unknown) {
    bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (results.length >= 64 || bytes > 12_000) return false;
    results.push(item);
    return true;
  }
  function read(file: unknown) {
    if (typeof file !== 'string' || !files.some(item => item.path === file)) throw new Problem(404, 'file_missing');
    return readSource(root, file)!;
  }
  const included = (file: string) => !args.pattern || path.posix.matchesGlob(file, String(args.pattern));
  if (op === 'list-directory' || op === 'find-files') {
    const prefix = args.directory ? args.directory + '/' : '';
    const rows = new Map<string, {path: string; bytes?: number; directory?: boolean}>();
    for (const file of files) {
      if (!file.path.startsWith(prefix) || !included(file.path)) continue;
      const slash = op === 'list-directory' ? file.path.indexOf('/', prefix.length) : -1;
      const key = slash < 0 ? file.path : file.path.slice(0, slash);
      rows.set(key, slash < 0 ? file : { path: key, directory: true });
    }
    let i = 0;
    for (const item of rows.values()) {
      if (i >= first && !add(item)) return page(i + ':0');
      i++;
    }
    return page();
  }
  if (op === 'read-lines' || op === 'list-symbols' || op === 'compare-files') {
    const source = read(args.path);
    let rows: {line: number; text: string; kind?: string}[];
    if (op === 'compare-files') {
      const changes = lineDiff(source, read(args.other));
      if (!changes) throw new Problem(413, 'file_large');
      let before = 0, after = 0;
      rows = [];
      for (const {kind, text} of changes) {
        if (kind !== 'add') before++;
        if (kind !== 'remove') after++;
        if (kind !== 'same') rows.push({ kind, line: kind === 'add' ? after : before, text });
      }
    } else {
      const lines = source.split(/\r\n?|\n/);
      if (!lines.at(-1)) lines.pop();
      rows = lines.map((text, i) => ({ line: i + 1, text }));
      if (op === 'list-symbols') {
        const declaration = /^\s*(?:(?:pub|export|default|abstract|async|declare|public|private|static)\s+)*(?:class|function\*?|interface|type|enum|const|let|var|def|fn|func|struct|trait|mod)\s+[$_\p{ID_Start}]/u;
        rows = rows.filter(row => declaration.test(row.text));
      } else rows = rows.slice(Number(args.start ?? 1) - 1, Number(args.end ?? rows.length));
    }
    for (let i = first; i < rows.length; i++) {
      const row = rows[i];
      // Retain every part of long lines instead of silently clipping them.
      const chars = Array.from(row.text);
      for (let pos = i === first ? offset : 0; pos === 0 || pos < chars.length; pos += 1024) {
        if (!add({ ...row, column: pos + 1, text: chars.slice(pos, pos + 1024).join('') })) return page(i + ':' + pos);
      }
    }
    return page();
  }

  const literal = String(args.query ?? args.name);
  const needle = args.caseSensitive === false ? literal.toLowerCase() : literal;
  // Identifier validation above permits just one regexp metacharacter, $.
  const word = op === 'find-references'
    ? new RegExp('(?<![$\\p{ID_Continue}])' + needle.replaceAll('$', '\\$') + '(?![$\\p{ID_Continue}])', 'u') : null;
  let searched = 0;
  for (let i = first; i < files.length; i++) {
    if ((i - first) % 16 === 0) { await setImmediate(); check(); }
    const file = files[i];
    if (!included(file.path)) continue;
    if (file.bytes > FILE_LIMIT) { skipped++; continue; }
    if (searched >= 4 * 1024 * 1024) return page(i + ':0');
    let text: string;
    try { text = readSource(root, file.path)!; } catch { skipped++; continue; }
    searched += file.bytes;
    const lines = text.split(/\r\n?|\n/);
    for (let j = i === first ? offset : 0; j < lines.length; j++) {
      const line = lines[j];
      const at = word ? line.search(word) : (args.caseSensitive === false ? line.toLowerCase() : line).indexOf(needle);
      if (at < 0) continue;
      const from = Math.max(0, at - 80);
      if (!add({ path: file.path, line: j + 1, text: line.slice(from, at + needle.length + 100) })) return page(i + ':' + j);
    }
  }
  return page();
}
