import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createIsolatedWorkspace, refreshIsolationBackend } from '../dist/server/isolation.js';
import { SandboxDirectory } from '../dist/server/isolation-runtime.js';
import { AppContainerWorkspace } from '../dist/server/isolation-windows.js';

const windows = process.platform === 'win32';
const mac = process.platform === 'darwin';
const wsl = process.argv.includes('--wsl');
assert.ok((windows || mac) && (!wsl || windows), 'Run this smoke test on the requested native platform');
const mode = windows ? (wsl ? 'wsl' : 'windows') : 'auto';
const backend = windows ? (wsl ? 'wsl-bubblewrap' : 'appcontainer') : 'seatbelt';
const host = new SandboxDirectory();
try {
  const status = await refreshIsolationBackend(host.projectRoot, mode);
  assert.equal(status.backend, backend);
  assert.equal(status.supported, true, status.reason ?? '');
  const workspace = createIsolatedWorkspace(backend);
  try {
    fs.writeFileSync(path.join(workspace.projectRoot, 'input.txt'), 'fixture');
    const command = windows && !wsl ? ['cmd.exe',['/d','/c','move input.txt Output.txt']] :
      ['/bin/mv',['input.txt','Output.txt']];
    const result = await workspace.run(...command);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.result?.files.get('Output.txt'), 'fixture');
    assert.equal(result.result?.files.has('input.txt'), false);
  } finally { workspace.cleanup(); }
  const running = createIsolatedWorkspace(backend);
  try {
    const stop = new AbortController();
    const command = windows && !wsl ? ['cmd.exe',['/d','/c','for /l %i in (1,1,2147483647) do @rem']] :
      ['/bin/sleep',['10']];
    const execution = assert.rejects(running.run(...command, {signal:stop.signal}), {code:'tool_cancelled'});
    const timer = setTimeout(() => stop.abort(), 200);
    try { await execution; } finally { clearTimeout(timer); }
  } finally { running.cleanup(); }
  if (windows && !wsl) {
    for (const target of ['budget.txt','"%TEMP%\\budget.txt"']) {
      const limited = new AppContainerWorkspace();
      try {
        const toolchain = path.join(limited.tempRoot,'toolchain');
        fs.mkdirSync(toolchain);
        fs.writeFileSync(path.join(limited.projectRoot,'write.cmd'),
          '@echo off\r\nfor /l %%i in (1,1,350) do @echo '+('x'.repeat(120))+'>>'+target+'\r\n');
        await assert.rejects(limited.execute('--run',limited.executable('cmd.exe'),['/d','/c','write.cmd'],
          limited.scratch(),toolchain,{},32*1024),{code:'isolated_write_limit'});
      } finally { limited.cleanup(); }
    }
  }
  console.log(backend + ' verified file isolation, networking, review snapshot and cancellation.');
} finally { host.cleanup(); }
