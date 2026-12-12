import fs from 'node:fs';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { PluginArguments } from '../shared/plugins.js';

const bundledWorker = fileURLToPath(new URL('./plugin-node-worker.mjs', import.meta.url));
const unpackedWorker = bundledWorker.replace(/app\.asar[/\\]/, 'app.asar.unpacked' + path.sep);
const workerPath = () => fs.existsSync(unpackedWorker) ? unpackedWorker : bundledWorker;

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as FunctionConstructor;
const timeoutMs = 15_000;
const outputLimit = 65_536;
const concurrency = 2;

let active = 0;
const waiting: (() => void)[] = [];

async function acquire() {
  if (active >= concurrency) await new Promise<void>(resolve => waiting.push(resolve));
  active++;
}

function release() {
  active--;
  waiting.shift()?.();
}

export function checkNodeTool(code: string) {
  new AsyncFunction('args', 'project', 'node', 'require', 'process', 'fetch', "'use strict';\n" + code);
}

interface NodeJob {
  code: string;
  args: PluginArguments;
  project: { root: string; files: { path: string; text: string }[] };
}

export async function runNodeTool(
  code: string,
  args: PluginArguments,
  project: { root: string; files: { path: string; text: string }[] },
  signal?: AbortSignal,
): Promise<string> {
  await acquire();
  try {
    if (signal?.aborted) throw new Error('aborted');
    return await execute({ code, args, project }, signal);
  } finally {
    release();
  }
}

function execute(job: NodeJob, signal?: AbortSignal): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let stderr = '';
    const child = fork(workerPath(), [], {
      cwd: job.project.root || process.cwd(),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '' },
      execPath: process.execPath,
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      serialization: 'json',
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-2_000); });

    const timer = setTimeout(() => finish(new Error('Node tool timed out after 15 seconds.')), timeoutMs);
    timer.unref();
    const onAbort = () => finish(new Error('aborted'));
    signal?.addEventListener('abort', onAbort, { once: true });

    function finish(error?: Error, output?: string) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      if (error) reject(error);
      else resolve(output!);
    }

    child.on('message', (message: unknown) => {
      const result = message as { ok?: boolean; value?: unknown; error?: unknown } | null;
      if (result?.ok && typeof result.value === 'string') {
        if (Buffer.byteLength(result.value) > outputLimit) finish(new Error('Tool output exceeds 64 KiB.'));
        else finish(undefined, result.value);
      } else {
        finish(new Error(typeof result?.error === 'string' ? result.error : 'JavaScript error'));
      }
    });
    child.on('error', error => finish(error));
    child.on('exit', (code, signal) => finish(new Error(
      'Node tool exited (' + (signal ?? code ?? 'unknown') + ')' + (stderr.trim() ? ' · ' + stderr.trim() : ''),
    )));
    try {
      child.send(job);
    } catch (error) {
      finish(error instanceof Error ? error : new Error('Unable to start the Node tool.'));
    }
  });
}
