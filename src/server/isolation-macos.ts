import fs from 'node:fs';
import path from 'node:path';
import { Problem } from '../shared/contracts.js';
import type { SandboxReason } from '../shared/permissions.js';
import { runSandboxProcess, SandboxDirectory, type RunOptions } from './isolation-runtime.js';
import { readSandboxDirectory } from './sandbox-files.js';
import { isolatedToolEnvironment, nativeToolName, seatbeltToolchain, type SeatbeltTool } from './native-toolchains.js';

const seatbelt = '/usr/bin/sandbox-exec';
const systemRoots = ['/bin', '/sbin', '/usr/bin', '/usr/lib', '/usr/libexec',
  '/System/Library', '/private/var/db/dyld'];
const supervisor = [
  'exec 3<&0',
  '"$@" </dev/null 3<&- &',
  'command_pid=$!',
  '(IFS= read -r stop <&3; kill -KILL "$command_pid" 2>/dev/null) &',
  'watcher_pid=$!',
  'wait "$command_pid"; result=$?',
  'kill "$watcher_pid" 2>/dev/null',
  'wait "$watcher_pid" 2>/dev/null',
  'exit "$result"',
].join('\n');

function profile(project: string, temp: string, tool?: SeatbeltTool) {
  const subpaths = (roots: string[]) => roots.map(root => '(subpath ' + JSON.stringify(root) + ')').join(' ');
  const literals = (files: string[]) => files.map(file => '(literal ' + JSON.stringify(file) + ')').join(' ');
  const ancestors = new Set<string>();
  for (const child of [project, temp, ...(tool?.files??[]), ...(tool?.directories??[])]) {
    for (let parent = path.dirname(child); parent !== '/'; parent = path.dirname(parent)) ancestors.add(parent);
  }
  const metadata = literals(['/', ...ancestors]);
  const runtime = subpaths(systemRoots);
  const scratch = subpaths([project, temp]);
  return [
    '(version 1)', '(deny default)', '(deny network*)', '(deny process-fork)',
    '(allow process-exec ' + runtime + ' ' + scratch + ')',
    '(allow file-read* ' + runtime + ' ' + scratch + ' (literal "/dev/null") (literal "/dev/urandom"))',
    '(allow file-read-metadata ' + metadata + ')',
    '(allow file-write* ' + scratch + ' (literal "/dev/null"))',
    '(allow sysctl-read (sysctl-name "kern.osrelease") (sysctl-name "hw.ncpu"))',
    ...(tool ? [
      '(allow process-exec ' + literals([tool.executable]) + ')',
      '(allow file-read* ' + literals(tool.files) + ' ' + subpaths(tool.directories) + ')',
      '(deny file-write* ' + literals(tool.files) + ' ' + subpaths(tool.directories) + ')',
      ...(tool.exclude.length ? ['(deny file-read* ' + subpaths(tool.exclude) + ')'] : []),
    ] : []),
  ].join('\n');
}

class SeatbeltWorkspace extends SandboxDirectory {
  execute(command: string, args: string[], temp: string, options?: RunOptions, tool?: SeatbeltTool) {
    const file = path.join(this.tempRoot, 'profile.sb');
    fs.writeFileSync(file, profile(this.projectRoot, temp, tool), { mode: 0o600 });
    const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: temp, TMPDIR: temp, LANG: 'C',
      NUVORA_ISOLATED: '1', NUVORA_NETWORK: 'offline', ...isolatedToolEnvironment, GIT_CONFIG_GLOBAL:'/dev/null' };
    return runSandboxProcess('/bin/sh', ['-c', supervisor, 'nuvora-seatbelt', seatbelt, '-f', file, command, ...args],
      this.projectRoot, env, { ...options, supervisor: true });
  }

  async run(command: string, args: string[], options?: RunOptions) {
    const name = nativeToolName(command);
    const candidate = name ? seatbeltToolchain(name) : undefined;
    const tool = candidate && (command === path.basename(command) || candidate.files.includes(command)) ? candidate : undefined;
    if (!tool && path.isAbsolute(command) && !systemRoots.some(root => command.startsWith(root + '/')) &&
        !command.startsWith(this.projectRoot + '/')) throw new Problem(403, 'sandbox_executable');
    const output = await this.execute(tool?.executable??command, args, this.scratch(), options, tool);
    return { ...output, result: output.code === 0 ? readSandboxDirectory(this.projectRoot) : undefined };
  }
}

export async function probeSeatbelt(): Promise<SandboxReason | null> {
  if (!fs.existsSync(seatbelt)) return 'sandboxSeatbeltMissing';
  const workspace = new SeatbeltWorkspace();
  try {
    const temp = workspace.scratch();
    const outside = path.join(workspace.tempRoot, 'outside.txt');
    const readOnly = path.join(workspace.tempRoot,'toolchain');
    fs.mkdirSync(readOnly,{mode:0o700});
    fs.writeFileSync(path.join(readOnly,'fixture.txt'),'tool\n');
    fs.writeFileSync(outside, 'private\n');
    const checks = [
      'if { IFS= read -r line < "$1"; } 2>/dev/null; then exit 20; fi',
      'if { printf wrong > "$1"; } 2>/dev/null; then exit 21; fi',
      'IFS= read -r fixture < "$2/fixture.txt" && test "$fixture" = tool || exit 26',
      'if { printf wrong > "$2/fixture.txt"; } 2>/dev/null; then exit 27; fi',
      'if { printf wrong > "$2/new.txt"; } 2>/dev/null; then exit 28; fi',
      'printf project > verified.txt && printf temp > "$TMPDIR/verified.txt" || exit 22',
      'if { true >/dev/tcp/127.0.0.1/1; } 2>"$TMPDIR/network.txt"; then exit 23; fi',
      'IFS= read -r result < "$TMPDIR/network.txt" || exit 24',
      'case "$result" in *"Operation not permitted"*|*"Permission denied"*) exit 0 ;; *) exit 25 ;; esac',
    ].join('\n');
    const tool = {executable:'/bin/bash',files:[],directories:[readOnly],exclude:[]};
    const output = await workspace.execute('/bin/bash', ['-c', checks, 'nuvora-probe', outside, readOnly], temp, { timeoutMs: 5000 },tool);
    if (output.code !== 0 || fs.readFileSync(outside, 'utf8') !== 'private\n' ||
        fs.readFileSync(path.join(workspace.projectRoot, 'verified.txt'), 'utf8') !== 'project' ||
        fs.readFileSync(path.join(temp, 'verified.txt'), 'utf8') !== 'temp') return 'sandboxProbeFailed';
    const fork = await workspace.execute('/bin/bash', ['-c', '(/bin/true); result=$?; exit "$result"'], temp, { timeoutMs: 8000 });
    return fork.code !== 0 && /fork.*(?:not permitted|permission denied)/i.test(fork.stderr) ? null : 'sandboxProbeFailed';
  } finally { workspace.cleanup(); }
}

export const seatbeltDriver = { probe: probeSeatbelt, create: () => new SeatbeltWorkspace() };
