import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const names = ['sandbox-windows-x64.exe', 'sandbox-windows-arm64.exe'];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

// An extracted complete source kit can be rebuilt offline with its matching runners.
export function readSandboxRunners(root) {
  const source = path.join(root, 'windows', 'sandbox-launcher.c');
  const native = path.join(root, 'dist', 'native');
  const hash = sha256(fs.readFileSync(source));
  if (!fs.existsSync(path.join(native, 'sandbox.json'))) return new Map();
  const manifest = JSON.parse(fs.readFileSync(path.join(native, 'sandbox.json'), 'utf8'));
  if (manifest.source !== hash) return new Map();
  const runners = new Map();
  for (const name of names) {
    const bytes = fs.readFileSync(path.join(native, name));
    if (sha256(bytes) !== manifest.executables[name]) throw Error('Windows sandbox runner bytes changed: ' + name);
    runners.set(name, bytes);
  }
  return runners;
}

export function writeSandboxRunners(root, runners, out = path.join(root, 'dist')) {
  const source = path.join(root, 'windows', 'sandbox-launcher.c');
  const native = path.join(out, 'native');
  const compiler = process.env.NUVORA_ZIG;
  if (!compiler && !runners.size) return;
  fs.mkdirSync(native, { recursive: true });
  const executables = {};
  for (const [index, name] of names.entries()) {
    const output = path.join(native, name);
    if (compiler) {
      const target = index === 0 ? 'x86_64-windows-gnu' : 'aarch64-windows-gnu';
      const result = spawnSync(compiler, ['cc', '-target', target, '-municode', '-O2', '-s', '-Wall', '-Wextra', '-Werror',
        source, '-o', output, '-luserenv', '-ladvapi32', '-lws2_32'], { stdio: 'inherit' });
      if (result.error || result.status !== 0) throw result.error ?? Error('Could not build ' + name);
    } else {
      fs.writeFileSync(output, runners.get(name));
    }
    executables[name] = sha256(fs.readFileSync(output));
  }
  fs.writeFileSync(path.join(native, 'sandbox.json'), JSON.stringify({
    source: sha256(fs.readFileSync(source)), executables,
  }, null, 2) + '\n');
}
