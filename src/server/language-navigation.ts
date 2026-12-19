import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PluginArguments } from '../shared/plugins.js';
import { Problem } from '../shared/contracts.js';

const workerFile = fileURLToPath(new URL('./language-worker.mjs', import.meta.url));
const executable = process.versions.electron ? workerFile.replace(/app\.asar[/\\]/, 'app.asar.unpacked' + path.sep) : workerFile;
type Locations = {
  results: { path:string; line:number; column:number; text:string }[];
  total:number; partial:boolean; files:number;
};
let active = 0;

export function positionSymbol(source: string, args: PluginArguments) {
  const row = source.split(/\r\n?|\n/)[Number(args.line) - 1];
  const pos = Number(args.column) - 1;
  if (!row || pos >= row.length) throw new Problem(400, 'invalid_input');
  for (const match of row.matchAll(/[$_\p{ID_Start}][$\p{ID_Continue}]*/gu)) {
    if (match.index <= pos && pos < match.index + match[0].length && match[0].length <= 160) return match[0];
  }
  throw new Problem(400, 'invalid_input');
}

export async function navigate(root:string, source:string, args:PluginArguments, first:number, check:()=>void) {
  if (!/\.[cm]?[jt]sx?$/i.test(String(args.path))) return {fallback:'unsupported_language'};
  if (active >= 2) return {fallback:'language_busy'};
  active++;
  let worker: Worker | undefined;
  try {
    worker = new Worker(executable, { workerData:{ root, file:args.path, line:args.line, column:args.column, action:args.action, source, first },
      execArgv:[], resourceLimits:{maxOldGenerationSizeMb:384, maxYoungGenerationSizeMb:32} });
    return await new Promise<{locations?:Locations;fallback?:string}>((resolve,reject) => {
      const deadline = setTimeout(() => done({fallback:'language_timeout'}), 15_000);
      const guard = setInterval(() => {
        try { check(); } catch (error) { clear(); reject(error); }
      },100);
      function clear() { clearInterval(guard); clearTimeout(deadline); }
      function done(value:{locations?:Locations;fallback?:string}) { clear(); resolve(value); }
      worker!.once('message', (locations:Locations) => done(locations.total ? {locations} : {fallback:'no_symbol'}));
      worker!.once('error', () => done({fallback:'language_error'}));
      worker!.once('exit', () => done({fallback:'language_exit'}));
    });
  } finally {
    await worker?.terminate();
    active--;
  }
}
