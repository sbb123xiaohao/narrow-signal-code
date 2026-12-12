import { execFileSync } from 'node:child_process';
import nodeFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

// Setup needs physical files; Electron's ASAR view treats app.asar as a directory.
const fs = process.versions.electron ? createRequire(import.meta.url)('original-fs') : nodeFs;
const info = file => fs.lstatSync(file, { throwIfNoEntry: false });
const key = file => process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);

export function validateInstallPath(folder, locations = {}) {
  const win = path.win32;
  if (typeof folder !== 'string' || !/^[a-z]:[\\/]/i.test(folder) || /[<>"|?*\x00-\x1f]/.test(folder) || folder.slice(2).includes(':') ||
      /(?:^|[\\/])[^\\/]*[ .](?:[\\/]|$)/.test(folder))
    throw Error('Select an absolute folder on a local drive for Narrow Signal.');
  const normalized = win.normalize(folder).replace(/\\+$/, '');
  const candidate = normalized.toLowerCase();
  if (candidate === win.parse(normalized).root.replace(/\\+$/, '').toLowerCase())
    throw Error('The application must have its own folder, not a drive root.');
  const inside = (child, parent) => child === parent || child.startsWith(parent + '\\');
  const profile = locations.profile;
  const data = [
    locations.systemRoot,
    profile && win.join(profile, '.nuvora-code'),
    locations.appData && win.join(locations.appData, 'Nuvora Code'),
    locations.appData && win.join(locations.appData, 'nuvora-code'),
    locations.localAppData && win.join(locations.localAppData, 'Nuvora Code Setup'),
  ].filter(Boolean).map(value => win.normalize(value).replace(/\\+$/, '').toLowerCase());
  const parents = [profile, locations.localAppData, locations.appData, locations.programFiles,
    locations.programFilesX86, locations.programData].filter(Boolean)
    .map(value => win.normalize(value).replace(/\\+$/, '').toLowerCase());
  if (data.some(root => inside(candidate, root) || inside(root, candidate)) || parents.some(root => inside(root, candidate)))
    throw Error('Select a separate application folder outside Windows and Narrow Signal data folders.');
  return normalized;
}

function directory(file) {
  const stat = info(file);
  if (!stat) return false;
  const parent = fs.realpathSync.native(path.dirname(file));
  if (!stat.isDirectory() || stat.isSymbolicLink() ||
      key(fs.realpathSync.native(file)) !== key(path.join(parent, path.basename(file)))) {
    throw Error('Unexpected folder or junction: ' + file);
  }
  return true;
}

function writeJournal(file, data) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    const serialized = JSON.stringify(data);
    if (Buffer.byteLength(serialized) > recordLimit) throw Error('Setup record is too large: ' + file);
    fs.writeFileSync(temp, serialized, { flag:'wx', flush:true });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force:true });
  }
}

const recordLimit = 16 * 1024 * 1024;
const within = (parent, child) => {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};

function readRecord(file) {
  const stat = info(file);
  if (!stat) return;
  if (!stat.isFile() || stat.size > recordLimit) throw Error('Invalid setup record: ' + file);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readProjectRoots(dbFile) {
  const stat = info(dbFile);
  if (!stat) return [];
  if (!stat.isFile()) throw Error('Cannot read project registrations: ' + dbFile);
  const db = new DatabaseSync(dbFile, { readOnly:true });
  try {
    if (!db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='projects'").get()) return [];
    return db.prepare('SELECT root FROM projects').all().map(({root}) => {
      if (typeof root !== 'string' || !path.isAbsolute(root)) throw Error('Invalid registered project path.');
      return root;
    });
  } finally { db.close(); }
}

function protectedProjects(roots, journal) {
  const record = path.join(path.dirname(journal), 'protected-projects.json');
  const saved = readRecord(record) ?? [];
  if (!Array.isArray(saved) || !saved.every(folder => typeof folder === 'string' && path.isAbsolute(folder)))
    throw Error('Invalid project protection record: ' + record);
  const projects = new Set([...saved, ...readProjectRoots(path.join(roots[0], 'workspace.sqlite'))]);

  const existingRoots = roots.filter(directory).map(root => fs.realpathSync.native(root));
  const relevant = (folder) => [...roots, ...existingRoots].some(root => within(root,folder) || within(folder,root));
  const protectedPaths = new Set();
  for (const project of projects) {
    if (relevant(project)) protectedPaths.add(path.resolve(project));
    try {
      const canonical = fs.realpathSync.native(project);
      if (relevant(canonical)) protectedPaths.add(canonical);
    } catch (error) {
      if (relevant(project) && !['ENOENT','ENOTDIR','EACCES','EPERM'].includes(error.code)) throw error;
    }
  }
  return { record, paths:[...protectedPaths] };
}

const cacheEntries = [
  ['Cache'], ['Code Cache'], ['GPUCache'], ['DawnGraphiteCache'], ['DawnWebGPUCache'],
  ['updates','versions'], ['updates','releases.json'],
];

function planReset(roots, journal, keepData) {
  // Validate the data roots before opening the registrations database.
  const existing = roots.map(directory);
  const protection = protectedProjects(roots, journal);
  const entries = [];
  for (const [index, root] of roots.entries()) {
    if (!existing[index]) continue;
    const canonical = fs.realpathSync.native(root);
    const projects = protection.paths.flatMap(project => [root, canonical].filter(base => within(base, project) || within(project, base))
      .map(base => within(project,base) ? root : path.join(root,path.relative(base,project))));
    if (!keepData && projects.some(project => key(project) === key(root))) {
      throw Error('A registered project covers the application data folder: ' + root +
        '\nMove the project, or choose to keep local data.');
    }
    function visit(relative) {
      const original = path.join(root, ...relative);
      if (!info(original) || projects.some(project => within(project,original))) return;
      if (!projects.some(project => within(original,project))) {
        entries.push([index,...relative]);
        return;
      }
      if (!directory(original)) return;
      for (const child of fs.readdirSync(original)) visit([...relative,child]);
    }
    if (keepData) {
      if (index === 0) continue;
      for (const relative of cacheEntries) {
        if (relative.length === 1 || directory(path.join(root,relative[0]))) visit(relative);
      }
    } else visit([]);
  }
  return { entries, protection };
}

function stagedPaths(roots, state, journal) {
  const bad = () => { throw Error('Invalid reset record: ' + journal); };
  if (!/^[a-f0-9-]{36}$/.test(state?.id) || !['prepared','committed'].includes(state.phase)) bad();
  const records = state.entries ?? (Array.isArray(state.indices) ? state.indices.map(index => [index]) : undefined);
  if (!Array.isArray(records) || !records.every(record => Array.isArray(record) && record.length &&
      Number.isInteger(record[0]) && record[0] >= 0 && record[0] < roots.length &&
      record.slice(1).every(part => typeof part === 'string' && part !== '.' && part !== '..' &&
        part.length && !/[\\/:\x00-\x1f]/.test(part) && (process.platform !== 'win32' || !/[ .]$/.test(part))))) bad();
  const seen = new Set(records.map(([index,...parts]) => key(path.join(roots[index],...parts))));
  if (seen.size !== records.length || records.some(([index,...parts]) =>
    parts.some((_,i) => seen.has(key(path.join(roots[index],...parts.slice(0,i))))))) bad();
  return records.map(([index,...parts], i) => ({
    original: path.join(roots[index],...parts),
    moved: roots[index] + '.nuvora-setup-' + state.id + (parts.length ? '-' + i : ''),
    parents: parts.map((_,j) => path.join(roots[index],...parts.slice(0,j))),
  }));
}

function restore(entries) {
  for (const {original,moved,parents} of [...entries].reverse()) {
    if (!info(moved)) continue;
    if (!parents.every(directory) || info(original))
      throw Error('Could not restore ' + original + '. Saved data is in ' + moved);
    fs.renameSync(moved, original);
  }
}

function removeTree(file) {
  const stat = info(file);
  if (!stat) return;
  // Electron's Windows recursive rm can traverse junctions. Unlink them explicitly.
  if (stat.isSymbolicLink()) { fs.unlinkSync(file); return; }
  if (!stat.isDirectory()) { fs.rmSync(file, {force:true}); return; }
  directory(file);
  for (const child of fs.readdirSync(file)) removeTree(path.join(file, child));
  fs.rmdirSync(file);
}

function discard(entries) {
  const pending = [];
  for (const {moved} of entries) {
    try { removeTree(moved); }
    catch { pending.push(moved); }
  }
  return pending;
}

// Finish confirmed cleanup or reverse uncommitted moves after an interruption.
export function recoverReset(roots, journal) {
  const state = readRecord(journal);
  if (state === undefined) return [];
  const entries = stagedPaths(roots, state, journal);
  if (state.phase === 'prepared') restore(entries);
  let pending = [];
  if (state.phase === 'committed') {
    // Older setup journals may contain an entire data tree with registered projects inside.
    // Keep such staging folders available for recovery instead of discarding those projects.
    const oldWorkspace = !state.entries && entries.find(entry => key(entry.original) === key(roots[0]));
    const registered = oldWorkspace && directory(oldWorkspace.moved) ? readProjectRoots(path.join(oldWorkspace.moved,'workspace.sqlite')) : [];
    const canDiscard = entries.filter(({original,moved}) => {
      if (!info(moved)) return true;
      if (!registered.some(project => within(project,original) || (within(original,project) &&
          info(path.join(moved,path.relative(original,project)))))) return true;
      pending.push(moved);
      return false;
    });
    pending.push(...discard(canDiscard));
  }
  if (!pending.length) {
    try { fs.unlinkSync(journal); }
    catch (error) {
      if (state.phase !== 'committed') throw error;
      pending.push(journal);
    }
  }
  return pending;
}

export function resetFolders(roots, journal, { rename = fs.renameSync, keepData = false } = {}) {
  const pending = recoverReset(roots, journal);
  if (pending.length) throw Error('Previous cleanup could not finish: ' + pending.join(', '));
  const { entries, protection } = planReset(roots, journal, keepData);
  if (!entries.length) return [];
  const state = { id:randomUUID(), phase:'prepared', entries };
  const paths = stagedPaths(roots, state, journal);
  for (const {moved} of paths) {
    if (info(moved)) throw Error('Reset destination already exists: ' + moved);
  }
  const journalDirectory = path.dirname(journal);
  if (!directory(journalDirectory)) fs.mkdirSync(journalDirectory, { recursive:true });
  // Persist project roots before moving the database that registered them.
  if (protection.paths.length) writeJournal(protection.record, protection.paths);
  writeJournal(journal, state);
  try {
    for (const entry of paths) rename(entry.original, entry.moved);
    writeJournal(journal, { ...state, phase:'committed' });
  } catch (error) {
    recoverReset(roots, journal);
    throw error;
  }
  return recoverReset(roots, journal);
}

function assertWorkspaceClosed(root) {
  if (!directory(root)) return;
  const lease = path.join(root, '.workspace-runtime.sqlite');
  const stat = info(lease);
  if (!stat) return;
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Workspace lock is not a regular file: ' + lease);
  const db = new DatabaseSync(lease);
  try {
    db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
  } catch {
    throw Error('Close Narrow Signal and any CLI sessions that use this workspace.');
  } finally {
    db.close();
  }
}

function stateFolders() {
  const {APPDATA, LOCALAPPDATA} = process.env;
  if (!APPDATA || !LOCALAPPDATA || !path.isAbsolute(APPDATA) || !path.isAbsolute(LOCALAPPDATA))
    throw Error('Could not find the current user profile.');
  const workspace = path.join(os.homedir(), '.nuvora-code');
  const local = path.join(LOCALAPPDATA, 'Nuvora Code Setup');
  const roots = [workspace, path.join(APPDATA, 'Nuvora Code'), path.join(APPDATA, 'nuvora-code')];
  directory(local);
  return {workspace, roots, journal:path.join(local, 'data-reset.json')};
}

function checkProgram(folder) {
  if (!directory(folder)) return;
  for (const child of fs.readdirSync(folder)) {
    const entry = path.join(folder, child);
    const stat = fs.lstatSync(entry);
    if (stat.isSymbolicLink()) throw Error('Unexpected link in program files: ' + entry);
    if (stat.isDirectory()) checkProgram(entry);
    else if (!stat.isFile()) throw Error('Unexpected entry in program files: ' + entry);
  }
}


function windowsInstallLocations() {
  return {
    profile: os.homedir(), appData: process.env.APPDATA, localAppData: process.env.LOCALAPPDATA,
    systemRoot: process.env.SystemRoot, programFiles: process.env.ProgramFiles,
    programFilesX86: process.env['ProgramFiles(x86)'], programData: process.env.ProgramData,
  };
}

function validateProgram(folder, target = false) {
  const locations = windowsInstallLocations();
  validateInstallPath(folder, locations);
  validateInstallPath(path.join(fs.realpathSync.native(path.dirname(folder)), path.basename(folder)), locations);
  if (!directory(folder)) {
    if (target) return;
    throw Error('The registered program folder does not exist.');
  }
  if (target && fs.readdirSync(folder).length)
    throw Error('The selected application folder is not empty. Choose a separate folder.');
  if (!target && (!info(path.join(folder,'Nuvora Code.exe'))?.isFile() || !info(path.join(folder,'resources','app.asar'))?.isFile()))
    throw Error('The registered folder does not contain a Narrow Signal installation.');
  checkProgram(folder);
}

function removeLaunchRegistrations(folder) {
  const exe = path.join(folder,'Nuvora Code.exe');
  const powershell = path.join(process.env.SystemRoot ?? 'C:\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const script = String.raw`
    $ErrorActionPreference = 'Stop'
    $exe = [IO.Path]::GetFullPath($env:NUVORA_CLEANUP_EXE)
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $shortName = ($identity.Name -split '\\')[-1]

    function Matches-Executable($command) {
      if ($command -isnot [string] -or !$command) { return $false }
      $expanded = [Environment]::ExpandEnvironmentVariables($command)
      if ($expanded -match '^\s*"([^"]+)"') { $expanded = $Matches[1] }
      elseif ($expanded -match '^\s*(.+?\.exe)(?:\s|$)') { $expanded = $Matches[1] }
      if (![IO.Path]::IsPathRooted($expanded)) { return $false }
      try { return [IO.Path]::GetFullPath($expanded) -ieq $exe }
      catch { return $false }
    }

    try {
      $run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
      $name = 'dev.nuvora.code'
      if (Test-Path $run) {
        $value = (Get-Item $run).GetValue($name)
        if (Matches-Executable $value) {
          Remove-ItemProperty -Path $run -Name $name
          $approved = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
          if ((Test-Path $approved) -and $null -ne (Get-Item $approved).GetValue($name)) {
            Remove-ItemProperty -Path $approved -Name $name
          }
        }
      }
    } catch {
      Write-Output ("Could not remove the sign-in entry. " + $_.Exception.Message)
    }

    try {
      $service = New-Object -ComObject 'Schedule.Service'
      $service.Connect()
      $tasks = $service.GetFolder('\')
      foreach ($task in $tasks.GetTasks(1)) {
        if ($task.Name -notmatch '^dev\.nuvora\.code\.schedule\.[a-f0-9]{12}$') { continue }
        $definition = $task.Definition
        $owner = $definition.Principal.UserId
        if (!$owner) { continue }
        $sameUser = $owner -ieq $identity.User.Value
        if (!$sameUser) {
          try { $sameUser = (New-Object Security.Principal.NTAccount($owner)).Translate([Security.Principal.SecurityIdentifier]).Value -eq $identity.User.Value }
          catch { $sameUser = $owner -ieq $shortName }
        }
        if (!$sameUser -or $definition.Actions.Count -ne 1) { continue }
        $action = $definition.Actions.Item(1)
        if ($action.Type -eq 0 -and (Matches-Executable $action.Path) -and $action.Arguments -match '(?:^|\s)"?--schedule-tick"?(?:\s|$)') {
          $tasks.DeleteTask($task.Name,0)
        }
      }
    } catch {
      Write-Output ("Could not remove a scheduled task. " + $_.Exception.Message)
    }

  `;
  try {
    return execFileSync(powershell, ['-NoProfile','-NonInteractive','-Command',script], {
      env:{...process.env,NUVORA_CLEANUP_EXE:exe}, windowsHide:true, timeout:30_000, encoding:'utf8',
    }).trim();
  } catch {
    return 'Could not check Windows sign-in entries or scheduled tasks.';
  }
}

function main(action, program) {
  if (process.platform !== 'win32') throw Error('Windows Setup data actions require Windows.');
  if (action === 'program' || action === 'target') {
    validateProgram(program, action === 'target');
    return;
  }
  if (!['prepare','reset','recover','uninstall-keep','uninstall-purge'].includes(action)) throw Error('Unsupported setup action.');
  const uninstall = action.startsWith('uninstall-');
  const workspace = path.join(os.homedir(), '.nuvora-code');
  const custom = process.env.NUVORA_HOME && key(process.env.NUVORA_HOME) !== key(workspace);
  const keepData = action === 'uninstall-keep' || Boolean(custom);
  if (uninstall) {
    // The uninstaller has moved the verified program aside. Its original path
    // identifies sign-in entries and tasks, not the location of this executable.
    validateInstallPath(program, windowsInstallLocations());
    validateProgram(path.dirname(process.execPath));
  } else if (program) {
    validateProgram(program);
  }

  const warnings = [];
  try {
    const {roots,journal} = stateFolders();
    const pending = recoverReset(roots, journal);
    if (action === 'recover') {
      warnings.push(...pending);
    } else {
      if (pending.length) throw Error('Previous cleanup could not finish. ' + pending.join(', '));
      if (custom && !uninstall) throw Error('NUVORA_HOME references a custom data folder. Setup can reset the default folders only.');
      assertWorkspaceClosed(workspace);
      if (action === 'prepare') {
        planReset(roots, journal, keepData);
        return;
      }
      warnings.push(...resetFolders(roots, journal, {keepData}));
    }
  } catch (error) {
    if (!uninstall || !keepData) throw error;
    warnings.push('Local data cleanup was skipped. ' + error.message);
  }

  if (program) {
    const warning = removeLaunchRegistrations(program);
    if (warning) warnings.push(warning);
  }
  if (warnings.length) {
    console.log(warnings.join('\r\n'));
    process.exitCode=2;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try { main(process.argv[2],process.argv[3]); }
  catch (error) { console.error(error.message); process.exitCode=1; }
}
