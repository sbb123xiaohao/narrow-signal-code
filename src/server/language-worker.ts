import { parentPort, workerData } from 'node:worker_threads';
import ts from 'typescript';
import { readProjectFile } from './sandbox-files.js';
import { misses, workspaceEntries } from './workspace-index.js';

// Do not load tsconfig, tsserver plugins, packages, global libraries or run
// project code. Module resolution sees only the vetted in-memory source set.
const { root, file, source, line, column, action, first } = workerData;
const extension = /\.[cm]?[jt]sx?$/i;
const files = new Map<string, string>([['/' + file, source]]);
let bytes = Buffer.byteLength(source);
let partial = false;
const skipped = misses();
for await (const item of workspaceEntries(root, () => {}, skipped)) {
  if (item.path === file || !extension.test(item.path)) continue;
  if (files.size >= 4096 || bytes >= 16 * 1024 * 1024) { partial = true; break; }
  const entry = readProjectFile(root, item.path);
  if (!entry) { partial = true; continue; }
  bytes += Buffer.byteLength(entry.text);
  if (bytes > 16 * 1024 * 1024) { partial = true; break; }
  files.set('/' + item.path, entry.text);
}
const service = ts.createLanguageService({
  getScriptFileNames: () => [...files.keys()],
  getScriptVersion: () => '1',
  getScriptSnapshot: name => files.has(name) ? ts.ScriptSnapshot.fromString(files.get(name)!) : undefined,
  getCurrentDirectory: () => '/',
  getDefaultLibFileName: () => '',
  getCompilationSettings: () => ({ allowJs: true, checkJs: true, noLib: true, types: [], jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler }),
  readFile: name => files.get(name),
  fileExists: name => files.has(name),
  readDirectory: () => [],
});
const name = '/' + file;
const program = service.getProgram()!;
const node = program.getSourceFile(name)!;
const pos = node.getPositionOfLineAndCharacter(line - 1, column - 1);
function locations(): readonly { fileName: string; textSpan: ts.TextSpan; detail?: string }[] {
  if (action === 'hover') {
    const info = service.getQuickInfoAtPosition(name, pos);
    return info ? [{ fileName: name, textSpan: info.textSpan,
      detail: ts.displayPartsToString(info.displayParts) + '\n' + ts.displayPartsToString(info.documentation) }] : [];
  }
  if (action === 'definition') return [...service.getDefinitionAtPosition(name, pos) ?? []];
  if (action === 'implementation') return service.getImplementationAtPosition(name, pos) ?? [];
  return service.getReferencesAtPosition(name, pos) ?? [];
}
const results = [];
const entries = locations().filter(entry => files.has(entry.fileName));
for (const entry of entries.slice(first, first + 64)) {
  const target = program.getSourceFile(entry.fileName)!;
  const point = target.getLineAndCharacterOfPosition(entry.textSpan.start);
  const start = target.getLineStarts()[point.line];
  const text = entry.detail ?? target.text.slice(start + Math.max(0, point.character - 80),
    Math.min(target.getLineStarts()[point.line + 1] ?? target.text.length, start + point.character + 180));
  results.push({path:entry.fileName.slice(1), line:point.line + 1, column:point.character + 1, text:text.trim().slice(0, 1000)});
}
parentPort!.postMessage({results, total:entries.length, partial:partial || skipped.unreadable>0, files:files.size});
