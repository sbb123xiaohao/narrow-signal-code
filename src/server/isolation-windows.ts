import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Problem } from '../shared/contracts.js';
import type { SandboxReason } from '../shared/permissions.js';
import { runSandboxProcess, SandboxDirectory, windowsJobMemoryLimit, workspaceBytesLimit, type RunOptions } from './isolation-runtime.js';
import { readSandboxDirectory } from './sandbox-files.js';
import { windowsSystemDirectory } from './isolation-wsl.js';
import { isWithin, nativeToolName, stageWindowsToolchain, windowsToolchain } from './native-toolchains.js';

function launcherPath() {
  if (process.arch !== 'x64' && process.arch !== 'arm64') return;
  const bundled = fileURLToPath(new URL('../native/sandbox-windows-' + process.arch + '.exe', import.meta.url));
  const physical = bundled.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
  return fs.statSync(physical, { throwIfNoEntry: false })?.isFile() ? physical : undefined;
}

export class AppContainerWorkspace extends SandboxDirectory {
  async execute(mode: '--run' | '--probe', command: string, args: string[], temp: string,
                toolchain: string, options?: RunOptions, directoryLimit = workspaceBytesLimit) {
    const launcher = launcherPath();
    if (!launcher) throw new Problem(403, 'isolation_unavailable');
    const marker = path.join(this.tempRoot, 'completed');
    const output = await runSandboxProcess(launcher, [
      mode, 'Nuvora.Sandbox.' + randomUUID(), this.projectRoot, temp, marker, toolchain,
      String(directoryLimit), String(windowsJobMemoryLimit), command, ...args,
    ], this.tempRoot, { SystemRoot: path.dirname(windowsSystemDirectory()) }, { ...options, supervisor: true });
    const stat = fs.lstatSync(marker, { throwIfNoEntry: false });
    const outcome = stat?.isFile() && stat.size <= 32 ? fs.readFileSync(marker, 'utf8') : '';
    if (outcome === 'write-limit') throw new Problem(413, 'isolated_write_limit');
    if (outcome !== 'completed') {
      throw new Problem(403, 'isolation_unavailable');
    }
    return output;
  }

  executable(command: string) {
    const system = windowsSystemDirectory(), workspace = this.projectRoot;
    if (command.includes(':') && !path.isAbsolute(command)) throw new Problem(403, 'sandbox_executable');
    const filename = path.extname(command) ? command : command + '.exe';
    const candidates = path.isAbsolute(filename) ? [filename] :
      /[\\/]/.test(filename) ? [path.resolve(workspace, filename)] : [path.resolve(system, filename), path.resolve(workspace, filename)];
    for (const candidate of candidates) {
      if (!/\.exe$/i.test(candidate) || (!isWithin(system, candidate) && !isWithin(workspace, candidate))) continue;
      try {
        const resolved = fs.realpathSync.native(candidate);
        if ((isWithin(system, resolved) || isWithin(workspace, resolved)) && fs.statSync(resolved).isFile()) return resolved;
      } catch { /* Try the next permitted executable. */ }
    }
    throw new Problem(403, 'sandbox_executable');
  }

  async run(command: string, args: string[], options?: RunOptions) {
    const toolchain = path.join(this.tempRoot,'toolchain');
    fs.mkdirSync(toolchain,{mode:0o700});
    const name = nativeToolName(command);
    const installed = name ? windowsToolchain(name) : undefined;
    const selected = installed && (command === path.basename(command) ||
      (path.isAbsolute(command) && !path.relative(command,path.join(installed.root,installed.relative))));
    const program = selected ? await stageWindowsToolchain(installed,toolchain,options?.signal) : this.executable(command);
    const output = await this.execute('--run', program, args, this.scratch(), toolchain, options);
    return { ...output, result: output.code === 0 ? readSandboxDirectory(this.projectRoot) : undefined };
  }
}

export async function probeAppContainer(): Promise<SandboxReason | null> {
  if (process.arch !== 'x64' && process.arch !== 'arm64') return 'sandboxCpu';
  const launcher = launcherPath();
  if (!launcher) return 'sandboxLauncherMissing';
  const workspace = new AppContainerWorkspace();
  try {
    const control = path.join(workspace.tempRoot, 'toolchain');
    const probe = path.join(control, 'probe.exe');
    const outside = path.join(workspace.tempRoot, 'outside.txt');
    const temp = workspace.scratch();
    fs.mkdirSync(control);
    fs.copyFileSync(launcher, probe);
    fs.writeFileSync(path.join(control,'seed.txt'),'seed');
    fs.writeFileSync(outside, 'private');
    fs.writeFileSync(path.join(workspace.projectRoot, 'seed.txt'), 'seed');
    const output = await workspace.execute('--probe', probe, [outside], temp, control, { timeoutMs: 8000 });
    return output.code === 0 && fs.readFileSync(outside, 'utf8') === 'private' &&
      fs.readFileSync(path.join(workspace.projectRoot, 'verified.txt'), 'utf8') === 'project' &&
      fs.readFileSync(path.join(temp, 'verified.txt'), 'utf8') === 'temp' &&
      fs.readFileSync(path.join(control, 'seed.txt'), 'utf8') === 'seed' ? null : 'sandboxProbeFailed';
  } finally { workspace.cleanup(); }
}

export const appContainerDriver = { probe: probeAppContainer, create: () => new AppContainerWorkspace() };
