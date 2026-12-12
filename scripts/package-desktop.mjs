import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const windowsFlag = flag => ['--win', '--windows', '-w'].includes(flag);
const otherPlatform = args.some(flag => ['--mac', '--macos', '-m', '--linux', '-l'].includes(flag));
const windows = args.some(windowsFlag) || (process.platform === 'win32' && !otherPlatform);
const script = windows
  ? fileURLToPath(new URL('./package-windows.mjs', import.meta.url))
  : require.resolve('electron-builder/out/cli/cli.js');
const options = windows ? args.filter(flag => !windowsFlag(flag)) : args;
const result = spawnSync(process.execPath, [script, ...options], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
