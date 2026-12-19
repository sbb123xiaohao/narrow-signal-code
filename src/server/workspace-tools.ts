import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { Problem, type Mode } from '../shared/contracts.js';
import { lineDiff } from '../shared/line-diff.js';
import { workspaceOperations, workspaceToolSource, type PluginArguments, type PluginParameter,
  type PluginTool, type WorkspaceOperation } from '../shared/plugins.js';
import { digest, FILE_LIMIT, INSPECTION_LIMIT, isWorkspacePath, workspaceRoot } from './files.js';
import { readProjectFile } from './sandbox-files.js';
import { misses, workspaceEntries, workspaceSize } from './workspace-index.js';
import { navigate, positionSymbol } from './language-navigation.js';

function param(description: string, required = false, type: PluginParameter['type'] = 'string'): PluginParameter {
  return { type, required, description };
}
const file = param('Exact project-relative file path, using /.', true);
const pattern = param('Optional case-sensitive project glob, e.g. src/**/*.ts. Supports *, ? and **.');
const cursor = param('Pass next from a previous page of the same query.');
const operations: Record<WorkspaceOperation, [string, Record<string, PluginParameter>]> = {
  'list-directory': ['List immediate files and folders in the project.', {
    directory: param('Relative directory. Omit for the project root.'), cursor,
  }],
  'find-files': ['Find project file paths and byte sizes by glob.', { pattern: param('Case-sensitive project glob, e.g. src/**/*.ts. Supports *, ? and **.', true), cursor }],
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
  'navigate-code': ['Look up a symbol by position across project sources. JS/TS semantic navigation, labeled lexical fallback otherwise.', {
    path: file, line: param('1-based source line.', true, 'integer'), column: param('1-based UTF-16 column inside the identifier.', true, 'integer'),
    action: param('definition, references, implementation or hover.', true), cursor,
  }],
  'read-result': ['Page through a recorded command log from this conversation and mode.', {
    id:param('Command receipt ID.',true), stream:param('stdout or stderr.',true),cursor,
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

export const projectTools = {
  id: workspaceToolSource, name: 'Project exploration · 项目探索', revision: 'workspace-2',
  modes: ['plan','build'] as Mode[], tools: workspaceOperations.map(op => workspaceTool(op, op)),
};

// Keep the fixed tool signatures in the reusable prompt prefix. The full
// schemas are available to custom loops and shared with argument validation.
const signatures = projectTools.tools.map(tool => {
  const params = Object.entries(tool.parameters).filter(([key]) => key !== 'cursor')
    .map(([key, spec]) => key + (spec.required ? '' : '?'));
  return tool.id + '(' + params.join(',') + ')';
});
export const explorationInstructions =
  'Read-only project tools (optional ?, next → cursor): ' + signatures.join(' ') +
  '. Use relative paths, globs, 1-based lines, literal text, lexical symbols. navigate-code: definition/references/implementation/hover, 1-based UTF-16. Request via final fenced nuvora JSON ' +
  JSON.stringify({plugins:[{plugin:projectTools.id,tool:'read-lines',args:{path:'file'}}]}) +
  '. Wait for approved results. Avoid repeated calls. Cite paths and lines.';

const validPath = (value: unknown) => typeof value === 'string' && isWorkspacePath(value);
const validLine = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const validPattern = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 200 &&
  !/[\\:\x00-\x1f!{}[\]()]/.test(value) && value.split('/').every(part => part && part !== '.' && part !== '..') &&
  (value.match(/\*/g)?.length ?? 0) <= 8;

export function workspaceTarget(op: WorkspaceOperation, args: PluginArguments) {
  const { path, other, directory, pattern, query, name, cursor, start, end } = args;
  if (!Object.hasOwn(operations, op) || Object.keys(args).some(key => !Object.hasOwn(operations[op][1], key))) return;
  if (Object.entries(operations[op][1]).some(([key, param]) => param.required && args[key] === undefined)) return;
  if (cursor !== undefined && (typeof cursor !== 'string' || !/^\d{1,9}:\d{1,9}$/.test(cursor))) return;
  if (pattern !== undefined && !validPattern(pattern)) return;
  if (directory !== undefined && !validPath(directory)) return;
  if (path !== undefined && !validPath(path)) return;
  if (other !== undefined && !validPath(other)) return;
  if (start !== undefined && !validLine(start) || end !== undefined && !validLine(end) ||
      typeof start === 'number' && typeof end === 'number' && start > end) return;
  if (query !== undefined && (typeof query !== 'string' || !query.trim() || query.length > 160 || /[\r\n\0]/.test(query))) return;
  if (name !== undefined && (typeof name !== 'string' || !/^[$_\p{ID_Start}][$\p{ID_Continue}]{0,159}$/u.test(name))) return;
  if (op === 'read-result') {
    if (typeof args.id!=='string' || !/^[a-f0-9-]{36}$/i.test(args.id) || !['stdout','stderr'].includes(String(args.stream))) return;
    return 'workspace:read-result:' + JSON.stringify([args.id,args.stream]);
  }
  if (op === 'navigate-code') {
    if (!validLine(args.line) || !validLine(args.column) || !['definition','references','implementation','hover'].includes(String(args.action))) return;
    return 'workspace:navigate-code:' + JSON.stringify([path,'**']);
  }
  return 'workspace:' + op + ':' + JSON.stringify(path ? [path, other].filter(Boolean) : [directory ?? pattern ?? '**']);
}

export function readInspection(root: string, file: unknown) {
  if (typeof file !== 'string') throw new Problem(400,'invalid_path');
  const size = workspaceSize(root, file);
  if (size === undefined) throw new Problem(404,'file_missing');
  if (size > INSPECTION_LIMIT) throw new Problem(413,'inspection_large');
  const source = readProjectFile(root,file);
  if (!source) throw new Problem(415,'not_text');
  return source.text;
}

// Each response fits the existing QuickJS receipt budget, including JSON
// escaping. Cursors refer to a fresh, deterministic index on each request.
export async function runWorkspaceTool(root: string, op: WorkspaceOperation, args: PluginArguments, check: () => void) {
  if (op==='read-result' || !workspaceTarget(op, args)) throw new Problem(400, 'invalid_input');
  check();
  root = workspaceRoot(root);
  const skippedByReason = misses();
  let navigation: Record<string, unknown> | undefined;
  const [first, offset] = String(args.cursor ?? '0:0').split(':').map(Number);
  const results: unknown[] = [];
  let bytes = 0;
  // Receipts outlive the approval card. Include the request so multiple reads
  // in the same turn can still be attributed to the correct files.
  let version:string|undefined;
  const page = (next?: string) => ({ request: args, ...(version ? {version} : {}), results, next,
    skipped: Object.values(skippedByReason).reduce((n, count) => n + count, 0), skippedByReason, navigation,
    indexTruncated: skippedByReason.unreadable > 0 });
  function add(item: unknown) {
    bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (results.length >= 64 || bytes > 12_000) return false;
    results.push(item);
    return true;
  }
  const read = (file: unknown) => readInspection(root, file);
  const included = (file: string) => !args.pattern || path.posix.matchesGlob(file, String(args.pattern));
  const directory = op === 'list-directory';
  const entries = workspaceEntries(root, check, skippedByReason, String(args.directory ?? ''), !directory);
  if (directory || op === 'find-files') {
    const pattern = String(args.pattern ?? '');
    // A known path must not depend on how many other files precede it.
    if (!directory && !/[*?]/.test(pattern) && isWorkspacePath(pattern)) {
      const size = workspaceSize(root,pattern);
      if (size !== undefined && !first) add({path:pattern, bytes:size});
      return page();
    }
    let i = 0;
    for await (const item of entries) {
      if (!included(item.path) || i++ < first) continue;
      const size = item.directory ? undefined : workspaceSize(root, item.path);
      if (!item.directory && size === undefined) { skippedByReason.unreadable++; continue; }
      if (!add(item.directory ? item : {path:item.path,bytes:size})) return page((i-1) + ':0');
    }
    return page();
  }
  if (op === 'read-lines' || op === 'list-symbols' || op === 'compare-files') {
    const source = read(args.path);
    if (op==='read-lines' && Buffer.byteLength(source) <= FILE_LIMIT) version=digest(source);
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
      const declaration = /^\s*(?:(?:pub|export|default|abstract|async|declare|public|private|static)\s+)*(?:class|function\*?|interface|type|enum|const|let|var|def|fn|func|struct|trait|mod)\s+[$_\p{ID_Start}]/u;
      rows = [];
      let count = 0;
      const start = Number(args.start ?? 1), end = Number(args.end ?? Infinity);
      for (const [line,text] of numberedLines(source)) {
        if (line > end) break;
        if (line < start || (op === 'list-symbols' && !declaration.test(text)) || count++ < first) continue;
        rows.push({line,text});
        if (rows.length > 64) break;
      }
    }
    const base = op === 'compare-files' ? 0 : first;
    for (let i = first-base; i < rows.length; i++) {
      const row = rows[i];
      // Retain every part of long lines instead of silently clipping them.
      const chars = Array.from(row.text);
      for (let pos = i+base === first ? offset : 0; pos === 0 || pos < chars.length; pos += 1024) {
        if (!add({ ...row, column: pos + 1, text: chars.slice(pos, pos + 1024).join('') })) return page((i+base) + ':' + pos);
      }
    }
    return page();
  }

  let literal = String(args.query ?? args.name);
  if (op === 'navigate-code') {
    const source = read(args.path);
    literal = positionSymbol(source, args);
    const { locations, fallback } = await navigate(root,source,args,first,check);
    check();
    if (locations) {
      navigation = {method:'typescript', symbol:literal, partial:locations.partial, files:locations.files};
      for (const entry of locations.results) {
        if (!add(entry)) return page((first+results.length) + ':0');
      }
      return page(first + results.length < locations.total ? (first+results.length) + ':0' : undefined);
    }
    navigation = {method:'lexical', symbol:literal, reason:fallback};
  } else if (op === 'find-references') navigation = {method:'lexical'};
  const needle = args.caseSensitive === false ? literal.toLowerCase() : literal;
  // Identifier validation above permits just one regexp metacharacter, $.
  const word = op === 'find-references' || op === 'navigate-code'
    ? new RegExp('(?<![$\\p{ID_Continue}])' + needle.replaceAll('$', '\\$') + '(?![$\\p{ID_Continue}])', 'u') : null;
  let searched = 0, index = 0;
  for await (const file of entries) {
    const i = index++;
    if (i < first || !included(file.path)) continue;
    if ((i - first) % 16 === 0) { await setImmediate(); check(); }
    if (searched >= 8 * 1024 * 1024) return page(i + ':0');
    // The reader checks size before allocating. Only probe metadata a
    // second time when an omitted file needs a precise diagnostic.
    const source = readProjectFile(root,file.path);
    if (!source) {
      const size = workspaceSize(root,file.path);
      if (size === undefined) skippedByReason.unreadable++;
      else if (size > INSPECTION_LIMIT) skippedByReason.oversized++;
      else { skippedByReason.notTextOrChanged++; searched += size; }
      continue;
    }
    searched += Buffer.byteLength(source.text);
    for (const [number,line] of numberedLines(source.text)) {
      const j = number - 1;
      if (i === first && j < offset) continue;
      const at = word ? line.search(word) : (args.caseSensitive === false ? line.toLowerCase() : line).indexOf(needle);
      if (at < 0) continue;
      const from = Math.max(0, at - 80);
      if (!add({ path: file.path, line: j + 1, text: line.slice(from, at + needle.length + 100) })) return page(i + ':' + j);
    }
  }
  return page();
}

function* numberedLines(text: string): Generator<[number, string]> {
  let start = 0, number = 1;
  for (const newline of text.matchAll(/\r\n?|\n/g)) {
    yield [number++, text.slice(start, newline.index)];
    start = newline.index + newline[0].length;
  }
  if (start < text.length) yield [number, text.slice(start)];
}
