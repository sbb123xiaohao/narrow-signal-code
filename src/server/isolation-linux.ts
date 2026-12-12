import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Problem } from '../shared/contracts.js';
import type { SandboxReason } from '../shared/permissions.js';
import { archiveBytesLimit, commandTimeout, outputLimit, SandboxDirectory, workspaceBytesLimit, type RunOptions } from './isolation-runtime.js';
import { readSandboxSnapshot } from './sandbox-result.js';
import { projectBytesLimit } from './sandbox-files.js';

const bubblewrap = '/usr/bin/bwrap';
let lastProbe: { at: number; reason: SandboxReason | null } | undefined;

// A seccomp filter is inherited by every descendant. Reject socket creation,
// alternate syscall ABIs and io_uring, including on hosts without net namespaces.
export function offlineFilter(arch = process.arch): Buffer {
  const linuxAuditArch = arch === 'x64' ? 0xc000003e : arch === 'arm64' ? 0xc00000b7 : 0;
  if (!linuxAuditArch) throw new Problem(403, 'isolation_unavailable');
  const x64 = [41, 42, 43, 44, 45, 46, 47, 49, 50, 53, 288, 299, 307];
  const arm64 = [198, 199, 200, 201, 202, 203, 206, 207, 211, 212, 242, 243, 269];
  const denied = [...(arch === 'x64' ? x64 : arm64), 425, 426, 427];
  const kill = 0x80000000;
  const deny = 0x00050001; // SECCOMP_RET_ERRNO | EPERM
  const allow = 0x7fff0000;
  const instructions = [
    [0x20, 0, 0, 4],                 // Load seccomp_data.arch.
    [0x15, 1, 0, linuxAuditArch],    // BPF_JEQ
    [0x06, 0, 0, kill],
    [0x20, 0, 0, 0],                 // Load seccomp_data.nr.
    [0x35, 0, 1, 0x40000000],        // BPF_JGE: reject x32 syscall numbers.
    [0x06, 0, 0, kill],
    ...denied.flatMap(number => [[0x15, 0, 1, number], [0x06, 0, 0, deny]]),
    [0x06, 0, 0, allow],
  ];
  const filter = Buffer.alloc(instructions.length * 8);
  for (const [index, [op, yes, no, value]] of instructions.entries()) {
    const offset = index * 8;
    filter.writeUInt16LE(op, offset);
    filter[offset + 2] = yes;
    filter[offset + 3] = no;
    filter.writeUInt32LE(value, offset + 4);
  }
  return filter;
}

function withOfflineFilter<T>(run: (descriptor: number) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuvora-filter-'));
  let fd: number | undefined;
  try {
    const file = path.join(dir, 'filter');
    fs.writeFileSync(file, offlineFilter(), { flag: 'wx', mode: 0o600 });
    fd = fs.openSync(file, 'r');
    return run(fd);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const runtimeMounts = ['/usr/bin', '/usr/lib', '/usr/lib64', '/usr/share', '/bin', '/lib', '/lib64'];

export function sanitizedToolEnv(): Record<string, string> {
  return { PATH: '/usr/bin:/bin', HOME: '/tmp', TMPDIR: '/tmp', LANG: 'C.UTF-8', NUVORA_ISOLATED: '1', NUVORA_NETWORK: 'offline' };
}

const exportWorkspace = '/bin/tar --format=posix --numeric-owner --one-file-system -cf - -C /workspace .';
export const workspaceLauncher = [
  '/bin/cp -pR -- /nuvora-input/. /workspace/ || exit $?',
  '(exec "$@") 5>&- || exit $?',
  'exec ' + exportWorkspace + ' >&5',
].join('\n');

export function linuxSandboxArgs(project: string): string[] {
  return [
    '--unshare-user', '--disable-userns', '--unshare-pid', '--unshare-ipc', '--unshare-uts',
    '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--clearenv', '--seccomp', '3',
    ...runtimeMounts.flatMap(dir => ['--ro-bind-try', dir, dir]),
    '--proc', '/proc', '--remount-ro', '/proc', '--dev', '/dev', '--remount-ro', '/dev',
    '--size', String(workspaceBytesLimit), '--tmpfs', '/tmp',
    '--size', String(workspaceBytesLimit), '--tmpfs', '/workspace', '--chdir', '/workspace',
    '--ro-bind', project, '/nuvora-input',
    '--remount-ro', '/',
    ...Object.entries(sanitizedToolEnv()).flatMap(([name, value]) => ['--setenv', name, value]),
  ];
}

export const linuxProbeCommand = [
  'test "$(/bin/cat seed.txt)" = seed',
  'printf local > probe.txt',
  'printf temp > /tmp/nuvora-probe.txt',
  'if (printf modified > /nuvora-input/seed.txt) 2>/dev/null; then exit 21; fi',
  'if (printf modified > /nuvora-probe.txt) 2>/dev/null; then exit 22; fi',
  'test ! -r "$1"',
  'test "$(/bin/cat /nuvora-input/seed.txt)" = seed',
  'if test -x /bin/bash; then',
  '  result=$(/bin/bash -c \'true >/dev/tcp/127.0.0.1/1\' 2>&1) && exit 23',
  '  case "$result" in *"Operation not permitted"*) ;; *) exit 24 ;; esac',
  'elif test -x /usr/bin/python3; then',
  '  /usr/bin/python3 -c \'import socket; socket.socket()\' 2> probe-network.txt && exit 23',
  '  /bin/grep -q "PermissionError" probe-network.txt',
  'else',
  '  /bin/grep -Eq "^Seccomp:[[:space:]]+2$" /proc/self/status',
  'fi',
].join('\n');

export function probeLinux(): SandboxReason | null {
  if (process.platform !== 'linux') return 'sandboxUnsupported';
  if (process.arch !== 'x64' && process.arch !== 'arm64') return 'sandboxCpu';
  if (lastProbe && Date.now() - lastProbe.at < 10_000) return lastProbe.reason;
  if (!fs.existsSync(bubblewrap)) return 'sandboxBubblewrapMissing';
  let reason: SandboxReason | null = 'sandboxProbeFailed';
  let probe: SandboxDirectory | undefined;
  try {
    probe = new SandboxDirectory();
    const outside = path.join(probe.tempRoot, 'outside.txt');
    fs.writeFileSync(outside, 'outside');
    fs.writeFileSync(path.join(probe.projectRoot, 'seed.txt'), 'seed');
    const project = probe.projectRoot;
    const result = withOfflineFilter(fd => spawnSync(bubblewrap, [
      ...linuxSandboxArgs(project), '--', '/bin/sh', '-c', workspaceLauncher, 'nuvora-probe',
      '/bin/sh', '-ec', linuxProbeCommand, 'nuvora-probe-args', outside,
    ], { cwd: '/', timeout: 2000, env: {}, stdio: ['ignore', 'ignore', 'ignore', fd, 'ignore', 'pipe'] }));
    if (result.status === 0 && result.output[5]?.includes(Buffer.from('./probe.txt')) &&
        fs.readFileSync(path.join(project, 'seed.txt'), 'utf8') === 'seed') reason = null;
  } catch { /* The platform stays unavailable unless the probe succeeds. */ }
  finally { probe?.cleanup(); }
  lastProbe = { at: Date.now(), reason };
  return reason;
}

export class IsolatedWorkspace extends SandboxDirectory {

  async runRestrictedCommand(
    command: string, args: string[], { signal, timeoutMs = commandTimeout }: RunOptions = {},
  ): Promise<{ code: number | null; stdout: string; stderr: string; archive: Buffer }> {
    if (probeLinux()) throw new Problem(403, 'isolation_unavailable');
    if (signal?.aborted) throw new Problem(409, 'tool_cancelled');

    const child = withOfflineFilter(fd => spawn(bubblewrap, [
      ...linuxSandboxArgs(this.projectRoot), '--json-status-fd', '4', '--',
      '/bin/sh', '-c', workspaceLauncher, 'nuvora-workspace', command, ...args,
    ], { cwd: '/', env: {}, detached: true, stdio: ['ignore', 'pipe', 'pipe', fd, 'pipe', 'pipe'] }));
    const channels: readonly (NodeJS.EventEmitter | null | undefined)[] = child.stdio;
    const archivePipe = channels[5];
    return await new Promise((resolve, reject) => {
      const stdout: Buffer[] = [], stderr: Buffer[] = [], status: Buffer[] = [], archive: Buffer[] = [];
      let remaining = outputLimit;
      let archiveSize = 0;
      let failure: Problem | undefined;
      function stop(error: Problem) {
        failure ??= error;
        try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* Already exited. */ }
      }
      const cancel = () => stop(new Problem(409, 'tool_cancelled'));
      const timer = setTimeout(() => stop(new Problem(408, 'isolated_timeout')), timeoutMs);
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();

      function collect(target: Buffer[], chunk: Buffer) {
        if (remaining > 0) target.push(chunk.subarray(0, remaining));
        remaining -= chunk.length;
      }
      child.stdout?.on('data', (chunk: Buffer) => collect(stdout, chunk));
      child.stderr?.on('data', (chunk: Buffer) => collect(stderr, chunk));
      child.stdio[4]?.on('data', (chunk:Buffer) => status.push(chunk));
      archivePipe?.on('data', (chunk: Buffer) => {
        if (failure) return;
        if (archiveSize + chunk.length > archiveBytesLimit) {
          stop(new Problem(413, 'isolated_result_limit'));
          return;
        }
        archiveSize += chunk.length;
        archive.push(chunk);
      });
      archivePipe?.on('error', () => {
        stop(new Problem(409, 'isolated_result_invalid'));
      });
      child.once('error', () => { failure ??= new Problem(403, 'isolation_unavailable'); });
      child.once('close', code => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (failure) return reject(failure);
        const started = Buffer.concat(status).toString('utf8').includes('"child-pid"');
        if (!started) return reject(new Problem(403, 'isolation_unavailable'));
        resolve({
          code, stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8') + (remaining < 0 ? '\n[output truncated]' : ''),
          archive: Buffer.concat(archive, archiveSize),
        });
      });
    });
  }

  async run(command: string, args: string[], options?: RunOptions) {
    const { archive, ...output } = await this.runRestrictedCommand(command, args, options);
    const result = output.code === 0 ? await readSandboxSnapshot(archive, projectBytesLimit) : undefined;
    return { ...output, result };
  }
}
