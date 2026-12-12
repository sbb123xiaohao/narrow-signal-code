import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { Problem, type WslDistribution } from '../shared/contracts.js';
import type { SandboxReason } from '../shared/permissions.js';
import { linuxProbeCommand, linuxSandboxArgs, offlineFilter, workspaceLauncher } from './isolation-linux.js';
import { archiveBytesLimit, commandTimeout, runSandboxProcess, SandboxDirectory, type RunOptions } from './isolation-runtime.js';
import { projectBytesLimit } from './sandbox-files.js';
import { readSandboxSnapshot } from './sandbox-result.js';

const execFileAsync = promisify(execFile);

export function windowsSystemDirectory() {
  return path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
}

function wslExecutable() {
  return path.join(windowsSystemDirectory(), 'wsl.exe');
}

function decodeWslOutput(buffer: Buffer): string {
  if (!buffer.length) return '';
  // wsl.exe on Windows outputs UTF-16LE; fallback to UTF-8 if no null bytes are present.
  const hasNull = buffer.includes(0);
  const text = hasNull ? buffer.toString('utf16le') : buffer.toString('utf8');
  return text.replace(/^\uFEFF/, '').replace(/\0/g, '');
}

export function parseWslListOutput(raw: string): WslDistribution[] {
  const distros: WslDistribution[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const isDefault = /^\s*\*/.test(line);
    const match = line.replace(/^\s*\*?\s*/, '').match(/^(.+?)\s{2,}(.+?)\s{2,}([12])\s*$/);
    if (!match) continue;
    const [, name, state, version] = match;
    distros.push({ name: name.trim(), isDefault, state: state.trim(), version: Number(version) });
  }
  return distros;
}

export async function listWslDistributions(): Promise<WslDistribution[]> {
  if (process.platform !== 'win32') return [];
  const program = wslExecutable();
  if (!fs.existsSync(program)) return [];
  try {
    const { stdout } = await execFileAsync(program, ['--list', '--verbose'], {
      encoding: 'buffer',
      timeout: 4_000,
      windowsHide: true,
    });
    return parseWslListOutput(decodeWslOutput(stdout));
  } catch {
    return [];
  }
}

export async function startWslDistribution(distro?: string): Promise<{ ok: boolean; distro: string; distros: WslDistribution[] }> {
  if (process.platform !== 'win32') throw new Problem(400, 'sandboxWslMissing');
  const program = wslExecutable();
  if (!fs.existsSync(program)) throw new Problem(400, 'sandboxWslMissing');
  const distros = await listWslDistributions();
  const target = distro?.trim() || distros.find(d => d.isDefault)?.name || distros[0]?.name || '';
  if (distro?.trim() && !distros.some(d => d.name === distro.trim())) {
    throw new Problem(400, 'invalid_input');
  }
  const args = target ? ['-d', target, '--exec', '/bin/true'] : ['--exec', '/bin/true'];
  try {
    await execFileAsync(program, args, { timeout: 15_000, windowsHide: true });
  } catch {
    throw new Problem(502, 'sandboxProbeFailed');
  }
  const updated = await listWslDistributions();
  return { ok: true, distro: target, distros: updated };
}

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const linuxArguments = linuxSandboxArgs('TRANSPORT_SEED').map(value =>
  value === 'TRANSPORT_SEED' ? '"$stage/project"' : quote(value)).join(' ');

export const wslScript = [
  'set -u',
  'transport=$(/usr/bin/wslpath -au "$1") || exit 70',
  'duration=$2; action=$3; shift 3',
  'case "$transport" in /*) ;; *) exit 70 ;; esac',
  'test -x /usr/bin/bwrap || exit 71',
  'test -x /usr/bin/timeout || exit 72',
  'case "$(/bin/uname -m)" in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; *) exit 73 ;; esac',
  'stage=$(/bin/mktemp -d /tmp/nuvora-wsl.XXXXXXXX) || exit 74',
  'job= watcher=',
  'cleanup() {',
  '  if [ -n "$watcher" ]; then kill "$watcher" 2>/dev/null; fi',
  '  if [ -n "$job" ]; then kill "$job" 2>/dev/null; wait "$job" 2>/dev/null; fi',
  '  /bin/rm -rf -- "$stage"',
  '}',
  'trap cleanup EXIT',
  'trap "exit 124" HUP INT TERM',
  '/bin/mkdir "$stage/project" && /bin/cp -R -- "$transport/project/." "$stage/project/" || exit 74',
  'if [ "$action" = probe ]; then',
  '  set -- /bin/sh -ec ' + quote(linuxProbeCommand) + ' nuvora-probe "$transport/outside.txt"',
  'fi',
  'exec 6<&0',
  '(',
  '  ulimit -f ' + String(Math.floor(archiveBytesLimit / 512)),
  '  exec /usr/bin/timeout -k 1s "$duration" /usr/bin/bwrap ' + linuxArguments +
    ' --json-status-fd 4 -- /bin/sh -c ' + quote(workspaceLauncher) + ' nuvora-wsl "$@"',
  ') </dev/null 3<"$transport/filter-$arch" 4>"$transport/status" 5>"$transport/archive" 6<&- &',
  'job=$!',
  '(IFS= read -r stop <&6; kill -TERM "$job" 2>/dev/null) &',
  'watcher=$!',
  'wait "$job"; result=$?; job=',
  'exit "$result"',
].join('\n');

class WslWorkspace extends SandboxDirectory {
  private readonly distro?: string;

  constructor(distro?: string) {
    super();
    this.distro = distro;
  }

  async execute(command: string, args: string[], options?: RunOptions, probe = false) {
    for (const arch of ['x64', 'arm64'] as const) {
      fs.writeFileSync(path.join(this.tempRoot, 'filter-' + arch), offlineFilter(arch), { flag: 'wx', mode: 0o600 });
    }
    const program = wslExecutable();
    const duration = Math.ceil((options?.timeoutMs ?? commandTimeout) / 1000) + 's';
    const prefix = this.distro ? ['-d', this.distro] : [];
    return await runSandboxProcess(program, [
      ...prefix,
      '--exec', '/usr/bin/env', '-i', 'PATH=/usr/bin:/bin', '/bin/sh', '-c', wslScript,
      'nuvora-wsl', this.tempRoot, duration, probe ? 'probe' : 'run', command, ...args,
    ], this.tempRoot, { SystemRoot: path.dirname(windowsSystemDirectory()) }, { ...options, supervisor: true });
  }

  resultPath(file: 'status' | 'archive') {
    return path.join(this.tempRoot, file);
  }

  started() {
    const status = this.resultPath('status');
    const file = fs.lstatSync(status, { throwIfNoEntry: false });
    return Boolean(file?.isFile() && file.size <= 4096 && fs.readFileSync(status, 'utf8').includes('"child-pid"'));
  }

  async snapshot() {
    const archive = this.resultPath('archive');
    const stat = fs.lstatSync(archive, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > archiveBytesLimit) throw new Problem(413, 'isolated_result_limit');
    return await readSandboxSnapshot(fs.readFileSync(archive), projectBytesLimit);
  }

  async run(command: string, args: string[], options?: RunOptions) {
    const output = await this.execute(command, args, options);
    if (!this.started()) throw new Problem(403, 'isolation_unavailable');
    return { ...output, result: output.code === 0 ? await this.snapshot() : undefined };
  }
}

export async function probeWsl(distro?: string): Promise<SandboxReason | null> {
  if (!fs.existsSync(wslExecutable())) return 'sandboxWslMissing';
  const workspace = new WslWorkspace(distro);
  try {
    fs.writeFileSync(path.join(workspace.tempRoot, 'outside.txt'), 'private');
    fs.writeFileSync(path.join(workspace.projectRoot, 'seed.txt'), 'seed');
    const output = await workspace.execute('/bin/true', [], { timeoutMs: 12_000 }, true);
    if (output.code === 71 && !workspace.started()) return 'sandboxBubblewrapMissing';
    if (output.code === 73 && !workspace.started()) return 'sandboxCpu';
    if (output.code !== 0 || !workspace.started()) return 'sandboxProbeFailed';
    const snapshot = await workspace.snapshot();
    return snapshot.files.get('probe.txt') === 'local' && snapshot.files.get('seed.txt') === 'seed' &&
      fs.readFileSync(path.join(workspace.tempRoot, 'outside.txt'), 'utf8') === 'private' &&
      fs.readFileSync(path.join(workspace.projectRoot, 'seed.txt'), 'utf8') === 'seed' ? null : 'sandboxProbeFailed';
  } finally { workspace.cleanup(); }
}

export const wslDriver = {
  probe: (distro?: string) => probeWsl(distro),
  create: (distro?: string) => new WslWorkspace(distro),
};
