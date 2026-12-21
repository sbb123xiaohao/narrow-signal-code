import fs from 'node:fs';
import os from 'node:os';
import { appIdentity, toastActivator } from '../src/desktop/windows-identity.ts';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const version = require('../package.json').version;
const buildDir = path.join(root, 'release');
const outDir = process.env.NUVORA_WINDOWS_OUTPUT ? path.resolve(process.env.NUVORA_WINDOWS_OUTPUT) : buildDir;

function certificate() {
  const file = process.env.WIN_CSC_LINK || process.env.CSC_LINK;
  const localPath = file?.startsWith('file:') ? fileURLToPath(file) : file;
  if (process.platform !== 'win32' || !localPath || !fs.statSync(localPath, { throwIfNoEntry:false })?.isFile()) {
    throw new Error('For Windows signing, provide a local PFX in WIN_CSC_LINK and SignTool on PATH or in NUVORA_SIGNTOOL.');
  }
  return path.resolve(localPath);
}

function compiler() {
  if (process.env.NUVORA_MAKENSIS) return process.env.NUVORA_MAKENSIS;
  if (process.platform !== 'win32') return 'makensis';
  const programFiles = [process.env['ProgramFiles(x86)'],process.env.ProgramFiles].filter(Boolean);
  const installed = programFiles.map(folder => path.join(folder, 'NSIS', 'makensis.exe'))
    .find(file => fs.statSync(file, { throwIfNoEntry:false })?.isFile());
  return installed ?? 'makensis.exe';
}

function run(tool, command, label) {
  const result = spawnSync(tool, command, { cwd: root, stdio: 'inherit', windowsHide: true });
  if (result.error) throw new Error(label + ' could not start: ' + result.error.message);
  if (result.status !== 0) throw new Error(label + ' failed with exit status ' + result.status);
}

function ensureWindowsX64(file, label) {
  const fd = fs.openSync(file, 'r');
  try {
    const dos = Buffer.alloc(64);
    const signature = Buffer.alloc(6);
    if (fs.readSync(fd, dos, 0, dos.length, 0) !== dos.length || dos.toString('ascii', 0, 2) !== 'MZ' ||
        fs.readSync(fd, signature, 0, signature.length, dos.readUInt32LE(0x3c)) !== signature.length ||
        signature.readUInt32LE(0) !== 0x4550 || signature.readUInt16LE(4) !== 0x8664) {
      throw new Error(label + ' must be a Windows x64 executable.');
    }
  } finally {
    fs.closeSync(fd);
  }
}

function ensureApplicationIcon(exe) {
  const { Data, NtExecutable, NtExecutableResource, Resource } = require('resedit');
  const image = NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true });
  const { entries } = NtExecutableResource.from(image);
  const group = Resource.IconGroupEntry.fromEntries(entries)[0];
  const expected = Data.IconFile.from(fs.readFileSync(path.join(root, 'static', 'icon.ico'))).icons;
  const actual = group?.getIconItemsFromEntries(entries) ?? [];
  const bytes = item => Buffer.from(item.generate ? item.generate() : item.bin);
  if (!expected.length || expected.length !== actual.length ||
      expected.some(({ data }) => !actual.some(item => bytes(item).equals(bytes(data))))) {
    throw new Error('The first executable icon group must match static/icon.ico.');
  }
}

// Keep setup-only code out of both the installed app and its ASAR. Compile
// the same native module for signed, unsigned and prebuilt payloads.
function buildSetupPlugin(directory, signed) {
  const output = path.join(directory, 'NarrowSetup.dll');
  run(process.env.NUVORA_ZIG || 'zig', [
    'cc', '-target', 'x86_64-windows-gnu', '-shared', '-Os', '-s', '-Wall', '-Wextra', '-Werror',
    'windows/setup-ui.c', 'windows/setup-running.c', '-o', output,
    '-lgdiplus', '-lgdi32', '-luser32', '-lcomctl32', '-lshell32', '-lole32',
  ], 'Windows setup controls (set NUVORA_ZIG to the Zig executable)');
  ensureWindowsX64(output, 'The setup controls');
  if (signed) run(process.execPath, [fileURLToPath(import.meta.url), '--sign-file', output], 'Setup controls signing');
}

function ensurePayload(app) {
  const exe = path.join(app, 'Nuvora Code.exe');
  const asar = path.join(app, 'resources', 'app.asar');
  if (!fs.statSync(exe, { throwIfNoEntry:false })?.isFile() || !fs.statSync(asar, { throwIfNoEntry:false })?.isFile()) {
    throw new Error('Expected an unpacked Windows x64 Narrow Signal app directory.');
  }
  const { extractFile, listPackage } = require('@electron/asar');
  const built = JSON.parse(extractFile(asar, 'package.json').toString('utf8'));
  if (built.name !== 'narrow-signal-code' || built.version !== version) {
    throw new Error('Windows payload version does not match ' + version + '.');
  }
  const files = new Set(listPackage(asar).map(name => name.replaceAll('\\', '/').replace(/^\//, '')));
  for (const required of ['dist/desktop/main.js', 'dist/server/core-runtime.js', 'dist/server/session-runs.js', 'dist/public/workbench.html', 'dist/server/document-worker.mjs', 'dist/server/language-worker.mjs', 'dist/native/sandbox-windows-x64.exe']) {
    if (!files.has(required)) throw new Error('Windows payload is missing ' + required + '.');
  }
  for (const name of files) {
    if (/\.zip$/i.test(name) || (!['package.json','LICENSE','dist'].includes(name) && !name.startsWith('dist/'))) {
      throw new Error('Unexpected item in Windows application archive: ' + name);
    }
  }
  const unpacked = asar + '.unpacked';
  if (['document','language'].some(name => !fs.statSync(path.join(unpacked, 'dist/server/'+name+'-worker.mjs'), { throwIfNoEntry:false })?.isFile())) {
    throw new Error('Each worker must be available outside the application archive.');
  }
  ensureWindowsX64(path.join(unpacked, 'dist/native/sandbox-windows-x64.exe'), 'The AppContainer launcher');
  for (const directory of ['cmaps', 'standard_fonts']) {
    const assets = path.join(unpacked, 'dist/public/pdf-assets', directory);
    if (!fs.statSync(assets, { throwIfNoEntry:false })?.isDirectory() || !fs.readdirSync(assets).length) {
      throw new Error('The PDF package is missing ' + directory + '.');
    }
  }
  ensureWindowsX64(exe, 'The bundled application');
  ensureApplicationIcon(exe);
}

if (args[0] === '--sign-file') {
  if (args.length !== 2 || !args[1]) throw new Error('Missing Windows signature target.');
  const pfx = certificate();
  const password = process.env.WIN_CSC_KEY_PASSWORD ?? process.env.CSC_KEY_PASSWORD;
  run(process.env.NUVORA_SIGNTOOL || 'signtool.exe', [
    'sign', '/fd', 'SHA256', '/tr', 'https://timestamp.digicert.com', '/td', 'SHA256', '/f', pfx,
    ...(password === undefined ? [] : ['/p', password]), args[1],
  ], 'Windows Authenticode signing');
} else {
  const signed = args.includes('--signed');
  const pathIndex = args.indexOf('--app-dir');
  const prebuilt = pathIndex < 0 ? undefined : args[pathIndex + 1];
  const flags = args.filter((_, index) => pathIndex < 0 || (index !== pathIndex && index !== pathIndex + 1));
  if (flags.some(arg => arg !== '--x64' && arg !== '--signed') ||
      (pathIndex >= 0 && (!prebuilt || prebuilt.startsWith('-'))) || (signed && prebuilt)) {
    throw new Error('Usage: node scripts/package-windows.mjs [--x64] [--app-dir <unpacked x64 app>] [--signed]');
  }
  if (signed) certificate();
  const app = prebuilt ? path.resolve(prebuilt) : path.join(buildDir, 'win-unpacked');
  const output = path.join(outDir, 'narrow-signal-code-' + version + '-windows-x64-setup.exe');
  const symbols = {
    APP_ID: appIdentity, TOAST_CLSID: toastActivator,
    APP_VERSION: version, WIN_VERSION: version + '.0', OUT_EXE: output, PAYLOAD_GLOB: path.join(app, '*'),
    APP_ICON: path.join(root, 'static', 'icon.ico'), DATA_TOOL: path.join(root, 'windows', 'data-reset.mjs'),
    BRAND_HEADER: path.join(root, 'windows', 'setup-header.bmp'),
    ...(signed ? { SIGN_NODE: process.execPath, SIGN_DRIVER: fileURLToPath(import.meta.url) } : {}),
  };
  if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version) || Object.values(symbols).some(input => /[\r\n\0"$]/.test(input))) {
    throw new Error('Use a numeric release version and paths without quotation marks or dollar signs.');
  }
  fs.mkdirSync(outDir, { recursive:true });
  if (!prebuilt) {
    run(process.execPath, [
      require.resolve('electron-builder/out/cli/cli.js'), '--win', '--x64', '--dir', '--publish', 'never',
      ...(signed ? ['--config.forceCodeSigning=true'] : []),
    ], 'Windows application bundle');
  }
  ensurePayload(app);
  const prefix = process.platform === 'win32' ? '/' : '-';
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'narrow-setup-'));
  try {
    buildSetupPlugin(directory, signed);
    run(compiler(), [
      prefix + 'WX', prefix + 'INPUTCHARSET', 'UTF8', prefix + 'DSETUP_PLUGINS=' + directory,
      ...Object.entries(symbols).map(([key, input]) => prefix + 'D' + key + '=' + input),
      path.join(root, 'windows', 'installer.nsi'),
    ], 'NSIS installer compiler');
  } finally {
    fs.rmSync(directory, { recursive:true, force:true });
  }
  ensureWindowsX64(output, 'The installer');
  console.log(output);
}
