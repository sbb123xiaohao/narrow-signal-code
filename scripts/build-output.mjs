import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';

// The previous dist can contain the only offline copy of the native runners.
// Keep it readable until all compilers have finished, including Vite and Zig.
export async function buildDistribution(root, compile) {
  const target = path.join(root, 'dist');
  const scratch = path.join(root, '.tmp');
  mkdirSync(scratch, { recursive: true });
  const stage = mkdtempSync(path.join(scratch, 'build-'));
  const next = path.join(stage, 'dist');
  const previous = path.join(stage, 'previous');
  let preserve = false;
  try {
    mkdirSync(next);
    await compile(next);
    if (existsSync(target)) renameSync(target, previous);
    try {
      renameSync(next, target);
    } catch (error) {
      if (existsSync(previous)) {
        try {
          renameSync(previous, target);
        } catch (restoreError) {
          preserve = true;
          throw new AggregateError([error, restoreError], 'Could not restore dist. Previous build retained at ' + previous);
        }
      }
      throw error;
    }
  } finally {
    if (!preserve) rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
  }
}
