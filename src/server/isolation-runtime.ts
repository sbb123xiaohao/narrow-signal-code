import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Problem } from '../shared/contracts.js';
import type { SandboxReason } from '../shared/permissions.js';
import type { SandboxSnapshot } from './sandbox-files.js';

export const workspaceBytesLimit = 64 * 1024 * 1024;
export const windowsJobMemoryLimit = 512 * 1024 * 1024;
export const archiveBytesLimit = workspaceBytesLimit + 8 * 1024 * 1024;
export const outputLimit = 24_576;
export const commandTimeout = 15_000;
export type RunOptions = { signal?: AbortSignal; timeoutMs?: number };
export type CommandOutput = { code: number | null; stdout: string; stderr: string };
export type SandboxOutput = CommandOutput & { result?: SandboxSnapshot };

export interface SandboxWorkspace {
  projectRoot: string;
  run(command: string, args: string[], options?: RunOptions): Promise<SandboxOutput>;
  cleanup(): void;
}

export interface SandboxDriver {
  probe(): SandboxReason | null | Promise<SandboxReason | null>;
  create(): SandboxWorkspace;
}

function makePrivateTreeRemovable(dir: string, device: number, owner: number) {
  const info = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!info?.isDirectory() || info.dev !== device || info.uid !== owner) return;
  if ((info.mode & 0o700) !== 0o700) fs.chmodSync(dir, (info.mode & 0o777) | 0o700);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) makePrivateTreeRemovable(path.join(dir, entry.name), device, owner);
  }
}

function sleepSync(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function removeTree(dir: string) {
  // WSL releases its 9P directory handles shortly after the supervisor exits,
  // and fs.rmSync's built-in retries do not always cover that window.
  const deadline = Date.now() + 3_000;
  let permissionsAdjusted = false;
  for (;;) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const owner = process.getuid?.();
      if (!permissionsAdjusted && owner !== undefined && (code === 'EACCES' || code === 'EPERM')) {
        const root = fs.lstatSync(dir, { throwIfNoEntry: false });
        if (!root) return;
        // Native programs can change permissions inside their private copy.
        makePrivateTreeRemovable(dir, root.dev, owner);
        permissionsAdjusted = true;
        continue;
      }
      if ((code === 'EACCES' || code === 'EPERM' || code === 'EBUSY' || code === 'ENOTEMPTY') &&
          Date.now() < deadline) {
        sleepSync(100);
        continue;
      }
      throw error;
    }
  }
}

export class SandboxDirectory {
  readonly tempRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'nuvora-isolated-'));
  readonly projectRoot = path.join(this.tempRoot, 'project');

  constructor() {
    try { fs.mkdirSync(this.projectRoot, { mode: 0o700 }); }
    catch (error) { this.cleanup(); throw error; }
  }

  scratch() {
    const dir = path.join(this.tempRoot, 'temp');
    fs.mkdirSync(dir, { mode: 0o700 });
    return dir;
  }

  cleanup() {
    removeTree(this.tempRoot);
  }
}

// Windows and WSL supervisors interpret closure of stdin as cancellation.
export async function runSandboxProcess(program: string, args: string[], cwd: string, env: NodeJS.ProcessEnv,
                                        options: RunOptions & { supervisor?: boolean } = {}): Promise<CommandOutput> {
  const { signal, timeoutMs = commandTimeout, supervisor = false } = options;
  if (signal?.aborted) throw new Problem(409, 'tool_cancelled');
  const child = spawn(program, args, {
    cwd, env, windowsHide: true, stdio: [supervisor ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  });
  return await new Promise((resolve, reject) => {
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let remaining = outputLimit;
    let failure: Problem | undefined;
    let force: NodeJS.Timeout | undefined;
    function stop(error: Problem) {
      if (failure) return;
      failure = error;
      if (supervisor) {
        child.stdin?.end();
        force = setTimeout(() => child.kill('SIGKILL'), 2500);
      } else {
        child.kill('SIGKILL');
      }
    }
    function collect(target: Buffer[], data: Buffer) {
      if (remaining > 0) target.push(data.subarray(0, remaining));
      remaining -= data.length;
    }
    const cancel = () => stop(new Problem(409, 'tool_cancelled'));
    const deadline = setTimeout(() => stop(new Problem(408, 'isolated_timeout')), timeoutMs);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    child.stdin?.on('error', () => {});
    child.stdout?.on('data', (data: Buffer) => collect(stdout, data));
    child.stderr?.on('data', (data: Buffer) => collect(stderr, data));
    child.once('error', () => { failure ??= new Problem(403, 'isolation_unavailable'); });
    child.once('close', code => {
      clearTimeout(deadline);
      clearTimeout(force);
      signal?.removeEventListener('abort', cancel);
      if (failure) return reject(failure);
      resolve({
        code, stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8') + (remaining < 0 ? '\n[output truncated]' : ''),
      });
    });
  });
}
