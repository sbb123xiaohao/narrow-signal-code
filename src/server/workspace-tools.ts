import path from 'node:path';
import { lstatSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { Problem, type Mode } from '../shared/contracts.js';
import { lineDiff } from '../shared/line-diff.js';
import { workspaceOperations, workspaceToolSource, type PluginArguments, type PluginParameter,
  type PluginTool, type WorkspaceOperation } from '../shared/plugins.js';
import { digest, FILE_LIMIT, INSPECTION_LIMIT, isWorkspacePath, workspaceRoot } from './files.js';
import { readProjectFile } from './sandbox-files.js';
import { misses, workspaceEntries, workspaceSize } from './workspace-index.js';
import { navigate, positionSymbol } from './language-navigation.js';
import { numberedLines, sourceRange } from './text-range.js';

function param(description: string, required = false, type: PluginParameter['type'] = 'string'): PluginParameter {
  return { type, required, description };
}
const file = param('Exact project-relative file path, using /.', true);
const pattern = param('Optional case-sensitive project glob, e.g. src/**/*.ts. Supports *, ? and **.');
const cursor = param('Omit initially. Use only next (digits:digits) from the same query.');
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
const explorationGuide =
  'Read-only project tools (optional ?, next → cursor): ' + signatures.join(' ') +
  '. Relative paths, globs, 1-based lines. navigate-code: definition/references/implementation/hover, 1-based UTF-16.' +
  ' Text fallback: final fenced nuvora JSON with a plugins array (plugin "'+projectTools.id+'", tool, args). Wait for results. Avoid repeated calls.';

export function explorationInstructions(mode: 'plan' | 'build') {
  const answer=mode==='plan'
    ? 'In a direct answer, honor the requested format. If the user asks for just a value, return that value alone without citations or a list.'
    : 'Cite paths and lines.';
  return explorationGuide+' '+answer;
}

const validPath = (value: unknown) => typeof value === 'string' && isWorkspacePath(value);
const validLine = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const validPattern = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 200 &&
  !/[\\:\x00-\x1f!{}[\]()]/.test(value) && value.split('/').every(part => part && part !== '.' && part !== '..') &&
  (value.match(/\*/g)?.length ?? 0) <= 8;

export interface ReadLabels {root:string;paths:ReadonlySet<string>}

// Normalize common wire spellings for host reads only. The exact arguments
// shown for approval are revalidated, stored and passed to the executor.
// Never drop a file, range or glob in order to make a request valid.
export function workspaceInputs(op: WorkspaceOperation, value:unknown, labels?:ReadLabels):unknown {
  if (!value || Array.isArray(value) || typeof value!=='object') return value;
  const args:Record<string,unknown>={...value};
  for (const [key,parameter] of Object.entries(operations[op][1])) {
    const v=args[key];
    if (key==='cursor' && (v===null || v==='' || v===0 || v==='0')) delete args[key];
    else if (typeof v==='string') {
      if (parameter.type==='integer' && /^[1-9]\d{0,15}$/.test(v)) args[key]=Number(v);
      else if (parameter.type==='boolean' && (v==='true' || v==='false')) args[key]=v==='true';
      else if (key==='directory' && (v==='.' || v==='./')) delete args[key];
      else if (['directory','path','other','pattern'].includes(key) && v.startsWith('./')) args[key]=v.slice(2);
    }
  }
  // The model can echo workspace/<path> from an attachment in any exact
  // file field. Resolve all labels together before computing the permission
  // target. Never reinterpret a glob, a directory or a continuation cursor.
  if (labels && args.cursor===undefined) {
    const pairs:[string,string][]=[];
    for (const key of ['path','other','pattern']) {
      const label=args[key];
      if (!Object.hasOwn(operations[op][1],key) || typeof label!=='string' || !label.startsWith('workspace/')) continue;
      const relative=label.slice('workspace/'.length);
      if (!validPath(label) || !labels.paths.has(relative) ||
          (key==='pattern' && (!validPattern(label)||/[*?]/.test(label)))) return args;
      pairs.push([key,relative]);
    }
    if (pairs.length) {
      try {
        // Even a dangling symlink or an unreadable workspace entry can
        // collide with a displayed label. In doubt keep the literal paths.
        if (!lstatSync(path.join(workspaceRoot(labels.root),'workspace'),{throwIfNoEntry:false})) {
          for (const [key,relative] of pairs) args[key]=relative;
        }
      } catch { /* Keep the original arguments. */ }
    }
  }
  return args;
}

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
      // Existing cursors count code points. Report UTF-16 columns to match
      // navigate-code, without allocating an array for a multi-MiB line.
      const skip = i+base === first ? offset : 0;
      let unit = 0;
      const advance = (count:number) => {
        for (let n = 0; n < count && unit < row.text.length; n++)
          unit += row.text.codePointAt(unit)! > 0xffff ? 2 : 1;
      };
      advance(skip);
      for (let pos = skip; pos === 0 || unit < row.text.length; pos += 1024) {
        const start = unit;
        advance(1024);
        if (!add({...row, column:start+1, text:row.text.slice(start,unit)})) return page((i+base) + ':' + pos);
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
      const searchable = args.caseSensitive === false ? line.toLowerCase() : line;
      const at = word ? line.search(word) : searchable.indexOf(needle);
      if (at < 0) continue;
      const {start,end} = sourceRange(line, searchable, Math.max(0, at - 80), at + needle.length + 100);
      if (!add({ path: file.path, line: j + 1, text: line.slice(start, end) })) return page(i + ':' + j);
    }
  }
  return page();
}
