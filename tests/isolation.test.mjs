import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { IsolatedWorkspace, buildIsolationSnapshot, probeIsolationBackend, sandboxCandidates, sanitizedToolEnv, workspaceBytesLimit } from '../dist/server/isolation.js';
import { readProjectFile, readSandboxDirectory } from '../dist/server/sandbox-files.js';
import { readSandboxSnapshot } from '../dist/server/sandbox-result.js';
import { SandboxDirectory } from '../dist/server/isolation-runtime.js';
import { nativeToolName, seatbeltToolchain, stageWindowsToolchain, windowsToolchain } from '../dist/server/native-toolchains.js';

import { parseWslListOutput } from '../dist/server/isolation-wsl.js';
import { restrictedCommandBackend, restrictedToolFor } from '../dist/server/work-commands.js';

test('WSL discovery reads localized rows and command approvals bind the selected distribution', () => {
  const output = [
    '  名称             状态           版本',
    '* Ubuntu Personal  正在运行       2',
    '  Debian           已停止         1',
    '  Fedora           Wird konvertiert    2',
  ].join('\r\n');
  assert.deepEqual(parseWslListOutput(output), [
    { name: 'Ubuntu Personal', isDefault: true, state: '正在运行', version: 2 },
    { name: 'Debian', isDefault: false, state: '已停止', version: 1 },
    { name: 'Fedora', isDefault: false, state: 'Wird konvertiert', version: 2 },
  ]);
  const ubuntu = restrictedToolFor('wsl-bubblewrap', 'Ubuntu Personal').revision;
  const debian = restrictedToolFor('wsl-bubblewrap', 'Debian').revision;
  assert.notEqual(ubuntu, debian);
  assert.notEqual(ubuntu, restrictedToolFor('wsl-bubblewrap').revision);
  assert.equal(restrictedCommandBackend(ubuntu), 'wsl-bubblewrap');
});

test('a real sandbox separates work files, runtime files, credentials and child-process networking', async t => {
  const backend = probeIsolationBackend(process.cwd());
  if (!backend.supported || !fs.existsSync('/usr/bin/python3')) return t.skip(backend.reason ?? 'Python is required for the socket check');
  const host = fs.mkdtempSync(path.join(os.tmpdir(), 'nuvora-test-private-'));
  t.after(() => fs.rmSync(host, { recursive: true, force: true }));
  const hostFile = path.join(host, 'private.txt');
  fs.writeFileSync(hostFile, 'outside');
  const sandbox = new IsolatedWorkspace();
  t.after(() => sandbox.cleanup());
  const seed = path.join(sandbox.projectRoot, 'seed.txt');
  fs.writeFileSync(seed, 'before');
  const code = [
    'import os, pathlib, socket, subprocess, sys',
    'assert not pathlib.Path(sys.argv[1]).exists()',
    'assert set(os.environ) <= {"PATH", "HOME", "TMPDIR", "LANG", "NUVORA_ISOLATED", "NUVORA_NETWORK", "LC_CTYPE", "PWD"}',
    'for directory in ("/workspace", "/tmp"):',
    '    stat = os.statvfs(directory)',
    '    assert stat.f_frsize * stat.f_blocks == int(sys.argv[2])',
    'assert pathlib.Path("seed.txt").read_text() == "before"',
    'pathlib.Path("seed.txt").write_text("after")',
    'pathlib.Path("child.txt").write_text("isolated")',
    'pathlib.Path("/tmp/private.txt").write_text("temporary")',
    'pathlib.Path("link").symlink_to(sys.argv[1])',
    'assert not pathlib.Path("link").exists()',
    'for filename in ("/outside.txt", "/nuvora-input/seed.txt"):',
    '    try:',
    '        pathlib.Path(filename).write_text("outside")',
    '    except OSError:',
    '        pass',
    '    else:',
    '        sys.exit(2)',
    'subprocess.run(["/usr/bin/python3", "-c", "import socket; socket.socket()"], check=False)',
  ].join('\n');
  const result = await sandbox.runRestrictedCommand('/usr/bin/python3', ['-c', code, hostFile, String(workspaceBytesLimit)]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /PermissionError/);
  const snapshot = await readSandboxSnapshot(result.archive, workspaceBytesLimit);
  assert.deepEqual(snapshot.files, new Map([['child.txt', 'isolated'], ['seed.txt', 'after']]));
  assert.equal(snapshot.omitted, true);
  await assert.rejects(readSandboxSnapshot(result.archive.subarray(0, 512), workspaceBytesLimit), { code: 'isolated_result_invalid' });
  assert.equal(fs.readFileSync(seed, 'utf8'), 'before');
  assert.equal(fs.existsSync(path.join(sandbox.projectRoot, 'child.txt')), false);
  assert.equal(fs.readFileSync(hostFile, 'utf8'), 'outside');
  sandbox.cleanup();
  assert.equal(fs.existsSync(sandbox.tempRoot), false);
});

test('stopping an isolated command terminates its child and reclaims private directories', async t => {
  const backend = probeIsolationBackend(process.cwd());
  if (!backend.supported) return t.skip(backend.reason);
  const sandbox = new IsolatedWorkspace();
  t.after(() => sandbox.cleanup());
  const service = new AbortController();
  const waiting = assert.rejects(sandbox.runRestrictedCommand('/usr/bin/sh', [
    '-c', 'mkdir private; chmod 000 private; sleep 2 & wait',
  ], { signal: service.signal }), { code: 'tool_cancelled' });
  await delay(150);
  service.abort();
  await waiting;
  sandbox.cleanup();
  assert.equal(fs.existsSync(sandbox.tempRoot), false);
});

test('an unavailable isolation backend does not start the command', async t => {
  const backend = probeIsolationBackend(process.cwd());
  if (backend.supported) return t.skip('Requires an unsupported platform or blocked sandbox backend');
  const sandbox = new IsolatedWorkspace();
  t.after(() => sandbox.cleanup());
  await assert.rejects(sandbox.runRestrictedCommand('touch', ['ran']), { code: 'isolation_unavailable' });
  assert.equal(fs.existsSync(path.join(sandbox.projectRoot, 'ran')), false);
});

test('only fixed environment values enter sandboxed tools and its network status is independent', () => {
  const clean = sanitizedToolEnv();
  assert.equal(clean.OPENAI_API_KEY, undefined);
  assert.equal(clean.HTTP_PROXY, undefined);
  assert.equal(clean.HOME, '/tmp');
  assert.equal(clean.NUVORA_NETWORK, 'offline');
  const snapshot = buildIsolationSnapshot({
    core: 'daily', projectRoot: process.cwd(), providerName: 'Selected model',
    providerConnected: true, openClawConfigured: false,
  });
  assert.equal(snapshot.network.modelConnection.active, true);
  assert.equal(snapshot.backend.supported, false);
  assert.deepEqual(snapshot.network.toolNetwork.allowedTargets, []);
});

test('sandbox mode selection restricts explicit Windows modes to a single driver', () => {
  assert.deepEqual(sandboxCandidates('windows','auto'),['appcontainer','wsl-bubblewrap']);
  assert.deepEqual(sandboxCandidates('windows','windows'),['appcontainer']);
  assert.deepEqual(sandboxCandidates('windows','wsl'),['wsl-bubblewrap']);
  assert.deepEqual(sandboxCandidates('linux','auto'),['bubblewrap']);
  assert.deepEqual(sandboxCandidates('wsl','auto'),['bubblewrap']);
  assert.deepEqual(sandboxCandidates('macos','auto'),['seatbelt']);
});

test('portable sandbox snapshots retain UTF-8 and omit binary, linked and oversized entries', async t => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'nuvora-snapshot-test-')));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  fs.writeFileSync(path.join(root,'fixture.txt'),'\uFEFF保留\r\n');
  fs.writeFileSync(path.join(root,'binary.txt'),Buffer.from([0,1]));
  fs.writeFileSync(path.join(root,'large.txt'),Buffer.alloc(2*1024*1024+1,42));
  fs.writeFileSync(path.join(root,'linked.txt'),'hard link');
  fs.linkSync(path.join(root,'linked.txt'),path.join(root,'alias.txt'));
  if (process.platform !== 'win32') fs.symlinkSync('fixture.txt',path.join(root,'shortcut.txt'));
  assert.equal(readProjectFile(root,'fixture.txt')?.text,'\uFEFF保留\r\n');
  const snapshot = readSandboxDirectory(root);
  assert.deepEqual([...snapshot.files],[['fixture.txt','\uFEFF保留\r\n']]);
  assert.equal(snapshot.omitted,true);
});

test('an unreadable sandbox directory does not hide readable sibling changes', t => {
  if (process.platform === 'win32' || process.getuid?.() === 0) return t.skip('Requires POSIX user permissions');
  const sandbox = new SandboxDirectory();
  const root = sandbox.projectRoot;
  for (const name of ['one', 'two']) fs.mkdirSync(path.join(root, name));
  const directory = fs.opendirSync(root);
  const first = directory.readSync().name, second = directory.readSync().name;
  directory.closeSync();
  const blocked = path.join(root, first);
  fs.writeFileSync(path.join(root, second, 'changed.txt'), 'readable');
  fs.chmodSync(blocked, 0);
  t.after(() => {
    if (fs.existsSync(blocked)) fs.chmodSync(blocked, 0o700);
    sandbox.cleanup();
  });
  const snapshot = readSandboxDirectory(root);
  assert.equal(snapshot.omitted, true);
  assert.equal(snapshot.files.get(second + '/changed.txt'), 'readable');
});

test('sandbox cleanup removes unreadable private directories without changing linked targets', t => {
  if (process.platform === 'win32' || process.getuid?.() === 0) return t.skip('Requires POSIX user permissions');
  const sandbox = new SandboxDirectory();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'nuvora-cleanup-control-'));
  const blocked = path.join(sandbox.scratch(), 'blocked');
  fs.mkdirSync(blocked);
  fs.writeFileSync(path.join(blocked, 'stage.txt'), 'temporary');
  fs.symlinkSync(outside, path.join(blocked, 'linked-outside'));
  fs.chmodSync(outside, 0o750);
  fs.chmodSync(blocked, 0);
  t.after(() => {
    if (fs.existsSync(blocked)) fs.chmodSync(blocked, 0o700);
    sandbox.cleanup();
    fs.rmdirSync(outside);
  });
  sandbox.cleanup();
  assert.equal(fs.existsSync(sandbox.tempRoot), false);
  assert.equal(fs.statSync(outside).mode & 0o777, 0o750);
});

test('native toolchain discovery stages only the selected Windows runtime files', async t => {
  const sandbox = new SandboxDirectory();
  t.after(() => sandbox.cleanup());
  const installs = path.join(sandbox.tempRoot,'Program Files');
  const write = (relative,body='fixture') => {
    const file = path.join(installs,relative);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,body);
    return file;
  };
  write('nodejs/node.exe');
  write('nodejs/unrelated.txt');
  write('Git/mingw64/bin/git.exe');
  write('Git/mingw64/bin/c-runtime.dll');
  write('Git/mingw64/bin/unrelated.exe');
  write('Git/etc/gitconfig');
  write('Git/mingw64/share/git-core/templates/config');
  write('Python312/python.exe');
  write('Python313/python.exe');
  write('Python313/Lib/stdlib.py');
  write('Python313/Lib/site-packages/installed.py');
  write('Python313/python3.dll');
  if (process.platform !== 'win32') fs.symlinkSync(path.join(installs,'nodejs/unrelated.txt'),path.join(installs,'Python313/Lib/link.py'));
  const env = {ProgramFiles:installs,PATH:path.join(installs,'untrusted-path')};
  assert.equal(nativeToolName('python3'), 'python');
  for (const [name, files] of [
    ['node',['node.exe']],
    ['git',['mingw64/bin/c-runtime.dll','mingw64/bin/git.exe','mingw64/share/git-core/templates/config']],
    ['python',['Lib/stdlib.py','python.exe','python3.dll']],
  ]) {
    const target = path.join(sandbox.projectRoot,name);
    const tool = windowsToolchain(name,env);
    if (name === 'python') assert.equal(path.basename(tool.root),'Python313');
    await stageWindowsToolchain(tool,target);
    const collected = fs.readdirSync(target,{recursive:true,withFileTypes:true})
      .filter(entry=>entry.isFile()).map(entry=>path.relative(target,path.join(entry.parentPath,entry.name)).split(path.sep).join('/'));
    assert.deepEqual(collected.sort(),files.sort());
  }
  const oversized = write('nodejs/node.exe');
  fs.truncateSync(oversized,129*1024*1024);
  await assert.rejects(stageWindowsToolchain(windowsToolchain('node',env),path.join(sandbox.projectRoot,'over-limit')),
    {code:'sandbox_toolchain_limit'});
});

test('the configured Seatbelt Python prefix scopes read access to its own standard library', t => {
  const sandbox = new SandboxDirectory();
  t.after(() => sandbox.cleanup());
  const root = sandbox.projectRoot;
  fs.mkdirSync(path.join(root,'bin'));
  fs.writeFileSync(path.join(root,'bin','python3'),'fixture');
  fs.mkdirSync(path.join(root,'lib','python3.13','site-packages'),{recursive:true});
  const tool = seatbeltToolchain('python',{NUVORA_SANDBOX_PYTHON_HOME:root});
  assert.equal(tool.executable,path.join(root,'bin','python3'));
  assert.deepEqual(tool.directories,[path.join(root,'lib','python3.13')]);
  assert.ok(tool.exclude.includes(path.join(root,'lib','python3.13','site-packages')));
  assert.equal(seatbeltToolchain('python',{NUVORA_SANDBOX_PYTHON_HOME:path.parse(root).root}),undefined);
});
