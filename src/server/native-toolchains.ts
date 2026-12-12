import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Problem } from '../shared/contracts.js';

export type NativeToolName = 'node' | 'git' | 'python';

const overrides: Record<NativeToolName, string> = {
  node: 'NUVORA_SANDBOX_NODE_HOME',
  git: 'NUVORA_SANDBOX_GIT_HOME',
  python: 'NUVORA_SANDBOX_PYTHON_HOME',
};

export function nativeToolName(program: string): NativeToolName | undefined {
  const command = path.basename(program).toLowerCase().replace(/\.exe$/, '');
  if (command === 'node' || command === 'git') return command;
  if (/^python(?:3(?:\.\d+)?)?$/.test(command)) return 'python';
}

export function isWithin(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return Boolean(relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

function real<T extends 'file' | 'directory'>(candidate: string, kind: T): string | undefined {
  try {
    const filename = fs.realpathSync.native(candidate), stat = fs.statSync(filename);
    return (kind === 'file' ? stat.isFile() : stat.isDirectory()) ? filename : undefined;
  } catch { return; }
}

function override(name: NativeToolName, env: NodeJS.ProcessEnv) {
  const candidate = env[overrides[name]];
  if (!candidate || !path.isAbsolute(candidate)) return;
  const root = real(candidate, 'directory');
  if (root && path.relative(root, path.parse(root).root) && path.relative(root, os.homedir())) return root;
}

export function namesIn(root: string, pattern: RegExp) {
  try {
    return fs.readdirSync(root).filter(name => pattern.test(name))
      .sort((a,b) => b.localeCompare(a,'en',{numeric:true}));
  } catch { return []; }
}

type WindowsTool = { name: NativeToolName; root: string; relative: string };

export function windowsToolchain(name: NativeToolName, env = process.env): WindowsTool | undefined {
  const preferred = override(name, env);
  if (env[overrides[name]] && !preferred) return;
  const roots = new Set([env.ProgramW6432, env.ProgramFiles].filter((dir): dir is string => Boolean(dir)));
  const directories = preferred ? [preferred] : [...roots].filter(dir=>path.isAbsolute(dir)).flatMap(dir => {
    const system = real(dir, 'directory');
    if (!system) return [];
    const installs = name === 'python' ? namesIn(system, /^Python3\d+(?:-arm64)?$/i) : [name === 'node' ? 'nodejs' : 'Git'];
    return installs.map(install => real(path.join(system, install), 'directory'))
      .filter((root): root is string => Boolean(root && isWithin(system, root)));
  });
  const executables = name === 'git' ? ['mingw64/bin/git.exe','clangarm64/bin/git.exe','mingw32/bin/git.exe'] :
    [name === 'node' ? 'node.exe' : 'python.exe'];
  for (const root of directories) {
    for (const relative of executables) {
      const absolute = path.join(root, relative);
      const executable = real(absolute, 'file');
      if (executable && !path.relative(absolute, executable)) return { name, root, relative };
    }
  }
}

const toolBytesLimit = 128 * 1024 * 1024;
const standardLibraryOmissions = new Set(['site-packages','dist-packages','__pycache__','__pypackages__','tests','test']);

export async function stageWindowsToolchain(tool: WindowsTool, target: string, signal?: AbortSignal) {
  let bytes = 0, count = 0;
  const safeName = (name: string) => !name.startsWith('.') && !standardLibraryOmissions.has(name.toLowerCase());
  async function copy(relative: string, include: (name:string)=>boolean, recursive: boolean) {
    if (signal?.aborted) throw new Problem(409,'tool_cancelled');
    if (++count > 20_000) throw new Problem(413,'sandbox_toolchain_limit');
    const from = path.join(tool.root,relative);
    let stat: fs.Stats;
    try { stat = await fsp.lstat(from); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    if (stat.isSymbolicLink() || path.relative(from,await fsp.realpath(from))) return;
    const to = path.join(target,relative);
    if (stat.isDirectory()) {
      const entries = await fsp.readdir(from,{withFileTypes:true});
      for (const entry of entries) {
        if (safeName(entry.name) && (entry.isDirectory() ? recursive : entry.isFile() && include(entry.name))) {
          await copy(path.join(relative,entry.name),include,recursive);
        }
      }
      return;
    }
    if (!stat.isFile() || stat.nlink !== 1) return;
    bytes += stat.size;
    if (bytes > toolBytesLimit) throw new Problem(413,'sandbox_toolchain_limit');
    await fsp.mkdir(path.dirname(to),{recursive:true,mode:0o700});
    await fsp.copyFile(from,to,fs.constants.COPYFILE_EXCL);
    const copied = await fsp.stat(to);
    if (copied.size !== stat.size) throw new Problem(409,'sandbox_executable');
  }

  if (tool.name === 'node') {
    await copy(tool.relative,()=>true,false);
  } else if (tool.name === 'git') {
    const bin = path.dirname(tool.relative);
    await copy(bin, name=>/^git\.exe$|\.dll$/i.test(name),false);
    await copy(path.join(path.dirname(bin),'share','git-core','templates'),()=>true,true);
  } else {
    await copy('.',name=>/^(?:python\d*\.exe|python\d*\.zip|python\d*\.dll|vcruntime\w*\.dll|.*\.pyd)$/i.test(name),false);
    await copy('DLLs',name=>/\.(?:dll|pyd)$/i.test(name),false);
    await copy('Lib',name=>/\.(?:py|txt|json|xml|dat|cfg|csv|html|css|typed)$/i.test(name),true);
  }
  const executable = path.join(target,tool.relative);
  if (!(await fsp.stat(executable).catch(()=>null))?.isFile()) throw new Problem(403,'sandbox_executable');
  return executable;
}

export type SeatbeltTool = { executable: string; files: string[]; directories: string[]; exclude: string[] };

export function seatbeltToolchain(name: NativeToolName, env = process.env): SeatbeltTool | undefined {
  const preferred = override(name,env);
  if (env[overrides[name]] && !preferred) return;
  if (name === 'node' && !preferred) {
    const executable = real('/usr/local/bin/node','file');
    if (executable !== '/usr/local/bin/node') return;
    return { executable, files:[executable], directories:[], exclude:[] };
  }
  const framework = '/Library/Frameworks/Python.framework/Versions';
  const root = preferred ?? (name === 'git' ? real('/Library/Developer/CommandLineTools/usr','directory') : real(framework+'/Current','directory'));
  if (!root || (!preferred && name === 'python' && (!isWithin(framework,root) || !/^3\.\d+$/.test(path.basename(root))))) return;
  const filename = path.join(root,'bin',name === 'python' ? 'python3' : name);
  const executable = real(filename,'file');
  if (!executable || !isWithin(root,executable)) return;
  const files = [...new Set([filename,executable])];
  const directories: string[] = [];
  const exclude: string[] = [];
  const addDirectory = (directory: string) => {
    const actual = real(directory,'directory');
    if (actual && isWithin(root,actual)) {
      directories.push(actual);
      return actual;
    }
  };
  if (name === 'python') {
    const library = path.join(root,'lib');
    for (const version of namesIn(library,/^python3\.\d+$/)) {
      const actual = addDirectory(path.join(library,version));
      if (!actual) continue;
      for (const forbidden of ['site-packages','dist-packages','__pypackages__']) {
        exclude.push(path.join(actual,forbidden));
      }
    }
    const frameworkLibrary = real(path.join(root,'Python'),'file');
    if (frameworkLibrary && isWithin(root,frameworkLibrary)) files.push(frameworkLibrary);
  } else if (name === 'git') {
    addDirectory(path.join(root,'libexec','git-core'));
    addDirectory(path.join(root,'share','git-core','templates'));
  }
  return { executable, files, directories, exclude };
}

export const isolatedToolEnvironment = {
  GIT_CONFIG_NOSYSTEM:'1', GIT_TERMINAL_PROMPT:'0', PYTHONNOUSERSITE:'1', PYTHONDONTWRITEBYTECODE:'1',
};
