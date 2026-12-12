import { createRequire } from 'node:module';
import path from 'node:path';

interface NodeJob {
  code: string;
  args: unknown;
  project: { root: string; files: { path: string; text: string }[] };
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as FunctionConstructor;

process.once('message', async (job: NodeJob) => {
  const reply = (message: unknown) => process.send?.(message);
  try {
    const root = job.project.root || process.cwd();
    const node = {
      require: createRequire(path.join(root, 'nuvora-plugin.cjs')),
      process,
      fetch: globalThis.fetch,
      cwd: root,
    };
    const fn = new AsyncFunction('args', 'project', 'node', 'require', 'process', 'fetch', "'use strict';\n" + job.code);
    const value = await fn(job.args, job.project, node, node.require, node.process, node.fetch);
    const text = JSON.stringify(value === undefined ? null : value);
    if (Buffer.byteLength(text) > 65_536) throw new Error('Tool output exceeds 64 KiB.');
    reply({ ok: true, value: text });
  } catch (error) {
    reply({ ok: false, error: error instanceof Error ? error.message.slice(0, 500) : 'JavaScript error' });
  } finally {
    process.exit(0);
  }
});
