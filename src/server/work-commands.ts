import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Problem, commandEditLimit, isPlainText, type Edit, type Project } from '../shared/contracts.js';
import { sandboxBackends, type IsolationBackendStatus, type SandboxBackend } from '../shared/permissions.js';
import { commandToolSource,type InstalledPlugin,type PluginArguments } from '../shared/plugins.js';
import { checkedPath, exactFileName, FILE_LIMIT, renameName } from './files.js';
import { createIsolatedWorkspace, projectSandbox } from './isolation.js';
import { captureCommand,saveTranscript } from './command-output.js';
import { type SandboxOutput } from './isolation-runtime.js';
import { chosenRuntime, componentObject } from './runtime-components.js';
import { populateProject, readProjectFile, type ProjectFile, type SandboxSnapshot } from './sandbox-files.js';
import type { Store } from './store.js';
import { editedSnapshot } from './verification.js';

const minimumTimeout = 1000;
// The native Windows launcher has its own 18-second deadline. Leave time for shutdown.
const maximumTimeout = (backend?: SandboxBackend) => backend === 'appcontainer' ? 15_000 : 90_000;
const defaultTimeout = (backend?: SandboxBackend) => Math.min(30_000, maximumTimeout(backend));
export function commandInputSchema(backend?: SandboxBackend) {
  return {
    type: 'object', additionalProperties: false, required: ['program', 'argv', 'verify'],
    properties: {
      program: {type:'string', description:'Executable name or path inside the sandbox'},
      argv: {type:'array', items:{type:'string'}, maxItems:64, description:'One string per literal argument, or [] for no arguments'},
      verify: {type:'boolean', description:'Required. Use true for tests and validation, false for other commands. Report the actual result.'},
      timeoutMs: {type:'integer', minimum:minimumTimeout, maximum:maximumTimeout(backend), default:defaultTimeout(backend)},
    },
  };
}

export const workCommands: InstalledPlugin = {
  enabled: true,
  revision: 'builtin-restricted-command-1',
  manifest: {
    format: 'nuvora-plugin-v1', id: commandToolSource, name: 'Narrow Signal Work', version: '1.0.0',
    description: 'Run a local command in an offline project copy under the workspace approval mode.',
    modes: ['build'],
    tools: [{
      id: 'run',
      description: 'Request a local build, test, or project command. Pass the executable separately from its argument array. Each command starts from a fresh offline copy of the saved project, without installed project dependencies. The working directory is the project root.',
      parameters: {
        program: { type: 'string', description: 'Executable name or absolute sandbox path', required: true },
        argv: { type: 'string', description: 'JSON array of individual argument strings', required: true },
        timeoutMs: { type: 'integer', description: 'Optional timeout in milliseconds', required: false },
      },
      files: 'none', code: '',
    }],
  },
};

export function restrictedCommandBackend(revision: string): SandboxBackend | undefined {
  if (revision === workCommands.revision) return 'bubblewrap';
  if (revision.startsWith(workCommands.revision + ':plugin:') && /:(?:[0-9a-f-]{36}|[0-9a-f]{64})$/.test(revision)) return 'plugin';
  if (revision.startsWith(workCommands.revision + ':wsl-bubblewrap:') && /:[0-9a-f]{64}$/.test(revision))
    return 'wsl-bubblewrap';
  return sandboxBackends.find(backend => revision === workCommands.revision + ':' + backend);
}

function commandRevision(backend: SandboxBackend, distro?: string, plugin?: IsolationBackendStatus['plugin']) {
  const revision = workCommands.revision + ':' + backend;
  if (backend === 'plugin') {
    if (!plugin) throw new Problem(409, 'isolation_changed');
    return revision + ':' + plugin.revision;
  }
  return backend === 'wsl-bubblewrap' && distro
    ? revision + ':' + createHash('sha256').update(distro).digest('hex')
    : revision;
}

export function restrictedToolFor(backend: SandboxBackend, distro?: string, plugin?: IsolationBackendStatus['plugin']): InstalledPlugin {
  const [tool] = workCommands.manifest.tools;
  const environment = backend === 'appcontainer' ? 'Use a Windows executable (.exe) or call node, git, or python directly when installed.' :
    backend === 'seatbelt' ? 'Use a macOS system executable or call an installed node, git, or python directly. The command cannot start subprocesses.' :
      'Use Linux executables and Linux paths.';
  return {
    ...workCommands, revision: commandRevision(backend, distro, plugin),
    manifest: { ...workCommands.manifest, name: plugin?.name ?? workCommands.manifest.name,
      tools: [{ ...tool, description: plugin?.description ?? tool.description + ' ' + environment }] },
  };
}

export function isVerificationCall(value:unknown) {
  const call=value as {plugin?:unknown;tool?:unknown;args?:{verify?:unknown}}|null;
  return call?.plugin===workCommands.manifest.id && call.tool===workCommands.manifest.tools[0].id && call.args?.verify===true;
}

export function parseRestrictedCommand(value: unknown, backend?: SandboxBackend) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['program', 'argv', 'timeoutMs', 'verify'].includes(key))) return;
  const {program, argv, timeoutMs, verify} = value as PluginArguments;
  if (verify!==undefined && typeof verify!=='boolean') return;
  if (typeof program !== 'string' || !program.trim() || program.trim() !== program ||
      program.length > 500 || program.includes('\0') ||
      (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) ||
        timeoutMs < minimumTimeout || timeoutMs > maximumTimeout(backend)))) return;
  let list: unknown = argv;
  if (typeof argv === 'string') {
    try { list = JSON.parse(argv); } catch { return; }
  }
  if (!Array.isArray(list) || list.length > 64 ||
      list.some(arg => typeof arg !== 'string' || arg.length > 4096 || arg.includes('\0'))) return;
  return { program, args: list as string[], timeoutMs: timeoutMs ?? defaultTimeout(backend) };
}

type FileProposal = Pick<Edit, 'path' | 'before' | 'after' | 'before_mode' | 'after_mode'>;
type CommandRun = { output: SandboxOutput; seed: ReturnType<typeof populateProject> };

function collectCommandEdits(store: Store, project: Project, session: string, message: string, call: string,
                             snapshot: SandboxSnapshot, originals: Map<string, ProjectFile>) {
  let omitted = snapshot.omitted;
  const deletions = [...originals].filter(([relative]) => !snapshot.files.has(relative));
  const folded = new Map<string, [string, ProjectFile] | null>();
  const deletedText = new Map<string, ProjectFile | null>();
  for (const deletion of deletions) {
    const key = renameName(deletion[0]);
    folded.set(key, folded.has(key) ? null : deletion);
    const source = deletion[1];
    deletedText.set(source.text, deletedText.has(source.text) ? null : source);
  }
  const pending = store.db.prepare("SELECT 1 FROM edits WHERE session=? AND path=? AND status='pending'");
  const add = store.db.prepare(
    "INSERT INTO edits(id,session,path,before,after,status,message,before_mode,after_mode,tool_call) VALUES(?,?,?,?,?,'pending',?,?,?,?)"
  );
  const proposals: FileProposal[] = [], renamed: FileProposal[] = [];
  const allNames = new Set<string>();
  for (const [relative, after] of snapshot.files) {
    const original = originals.get(relative);
    const before = original?.text ?? null;
    if (after === before) continue;
    if (Buffer.byteLength(after) > FILE_LIMIT || (before && Buffer.byteLength(before) > FILE_LIMIT)) {
      omitted = true;
      continue;
    }
    if (proposals.length + renamed.length === commandEditLimit || pending.get(session, relative)) {
      omitted = true;
      continue;
    }
    const caseRename = before === null ? folded.get(renameName(relative)) : undefined;
    const snapshotMode = snapshot.modes.get(relative) ?? 0;
    const sameText = before === null ? deletedText.get(after) : undefined;
    const movedMode = sameText?.mode != null && (sameText.mode | 0o600) === snapshotMode ? sameText.mode : null;
    try {
      const current = checkedPath(project.root, relative);
      if (before === null && fs.lstatSync(current, { throwIfNoEntry: false }) &&
          (!caseRename || exactFileName(current) || path.relative(checkedPath(project.root, caseRename[0]), fs.realpathSync.native(current)))) {
        omitted = true;
        continue;
      }
    } catch { omitted = true; continue; }
    const edit = {
      path: relative, before, after, before_mode: original?.mode,
      after_mode: original?.mode ?? caseRename?.[1].mode ?? movedMode ??
        (snapshotMode & 0o111 && process.platform !== 'win32' ? snapshotMode & 0o755 : null),
    };
    if (caseRename) {
      const key = renameName(relative);
      if (allNames.has(key)) omitted = true;
      allNames.add(key);
      renamed.push(edit);
    } else {
      proposals.push(edit);
    }
  }

  // A missing file is evidence of deletion only after a complete export. If
  // an output could not be proposed, keep the original side of any rename.
  if (proposals.length + renamed.length + deletions.length > commandEditLimit || deletions.some(([relative, before]) =>
    Buffer.byteLength(before.text) > FILE_LIMIT || pending.get(session, relative) || readProjectFile(project.root, relative)?.text !== before.text)) {
    omitted = true;
  }
  if (!omitted) {
    proposals.push(...renamed);
    for (const [relative, before] of deletions) {
      proposals.push({ path: relative, before: before.text, after: null, before_mode: before.mode });
    }
  }
  const editIds = proposals.map(edit => {
    const id = randomUUID();
    add.run(id, session, edit.path, edit.before, edit.after, message, edit.before_mode ?? null, edit.after_mode ?? null, call);
    return id;
  });
  return { changesOmitted: omitted, editIds };
}

// The caller records the result and its file proposals in the same transaction.
export function recordCommandResult(store: Store, project: Project, session: string, message: string, call: string, run: CommandRun) {
  const { result, transcript, ...output } = run.output;
  const log=transcript ? saveTranscript(store,session,call,transcript) : undefined;
  const step=store.db.prepare(`SELECT s.run FROM agent_steps s JOIN plugin_calls c ON c.message=s.message
    WHERE c.session=? AND c.id=? AND json_extract(c.args,'$.verify')=1`).get(session,call);
  const snapshot=step && editedSnapshot(store,String(step.run),file=>run.seed.originals.get(file));
  const changes = output.code === 0 && result
    ? collectCommandEdits(store, project, session, message, call, result, run.seed.originals)
    : { changesOmitted: false, editIds: [] };
  return { output: { ...output, log, coverage: {...run.seed.coverage,editedSnapshot:snapshot}, projectFilesOmitted: run.seed.omitted, changesOmitted: changes.changesOmitted },
    editIds: changes.editIds };
}

function runVirtualCommand(store: Store, project: Project, revision: string,
  command: NonNullable<ReturnType<typeof parseRestrictedCommand>>, signal?: AbortSignal): CommandRun {
  const provider = chosenRuntime(store, project.id, 'sandbox');
  if (!provider || provider.revision !== revision) throw new Problem(409, 'isolation_changed');
  const seed = populateProject(project.root, undefined, signal, 1_500_000);
  const files = new Map([...seed.originals].map(([name, file]) => [name, file.text]));
  const reply = componentObject('sandbox', provider.invoke({
    program: command.program, argv: command.args, timeoutMs: command.timeoutMs,
    files: Object.fromEntries(files), omitted: seed.omitted,
  }, 512_000));
  const { code, stdout = '', stderr = '', changes = [] } = reply;
  if (typeof code !== 'number' || !Number.isSafeInteger(code) || typeof stdout !== 'string' || typeof stderr !== 'string' ||
      !Array.isArray(changes) || changes.length > commandEditLimit) throw new Problem(422, 'runtime_failed', 'sandbox');
  // Only return a diff against files present in this exact, bounded snapshot.
  for (const item of changes) {
    const { path, content } = componentObject('sandbox', item);
    if (typeof path !== 'string' || !files.has(path) || typeof content !== 'string' ||
        !isPlainText(content) || Buffer.byteLength(content) > FILE_LIMIT) throw new Problem(422, 'runtime_failed', 'sandbox');
    files.set(path, content);
  }
  const capture=captureCommand();
  capture.stdout(Buffer.from(stdout));
  capture.stderr(Buffer.from(stderr));
  return { seed, output: { code, ...capture.finish(), result: { files, modes: new Map(), omitted: false } } };
}

export async function runProjectCommand(store: Store, project: Project, args: PluginArguments,
                                        signal: AbortSignal | undefined, approvedRevision: string,
                                        canRun?: () => boolean): Promise<CommandRun> {
  const command = parseRestrictedCommand(args, restrictedCommandBackend(approvedRevision));
  if (!command) throw new Problem(400, 'invalid_input');
  if (signal?.aborted) throw new Problem(409, 'tool_cancelled');
  const settings = store.settings();
  const mode = settings.sandboxMode;
  const distro = settings.wslDistro;
  const backend = await projectSandbox(store, project, true);
  if (signal?.aborted) throw new Problem(409, 'tool_cancelled');
  if (!backend.supported || backend.backend === 'unsupported') throw new Problem(403, 'isolation_unavailable', backend.reason ?? undefined);
  const current = store.settings();
  const savedRevision = approvedRevision === workCommands.revision ? commandRevision('bubblewrap') : approvedRevision;
  if (savedRevision !== commandRevision(backend.backend, distro, backend.plugin) || mode !== current.sandboxMode ||
      chosenRuntime(store, project.id, 'sandbox')?.revision !== backend.plugin?.revision ||
      (backend.backend === 'wsl-bubblewrap' && (distro ?? '') !== (current.wslDistro ?? '')))
    throw new Problem(409, 'isolation_changed');
  if (path.relative(project.root, fs.realpathSync.native(project.root)) ||
      project.root === path.parse(project.root).root || project.root === os.homedir()) {
    throw new Problem(403, 'isolated_project_required');
  }
  if (backend.backend === 'plugin') {
    if (canRun && !canRun()) throw new Problem(409, 'operation_permission_changed');
    return runVirtualCommand(store, project, backend.plugin!.revision, command, signal);
  }
  const sandbox = createIsolatedWorkspace(backend.backend, distro);
  try {
    const seed = populateProject(project.root, sandbox.projectRoot, signal);
    if (canRun && !canRun()) throw new Problem(409, 'operation_permission_changed');
    const output = await sandbox.run(command.program, command.args, { signal, timeoutMs:command.timeoutMs });
    return { output, seed };
  } finally {
    sandbox.cleanup();
  }
}
