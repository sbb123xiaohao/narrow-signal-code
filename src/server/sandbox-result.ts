import { Parser } from 'tar/parse';
import { Problem } from '../shared/contracts.js';
import { INSPECTION_LIMIT, isWorkspacePath } from './files.js';
import { maxSnapshotEntries, type SandboxSnapshot } from './sandbox-files.js';

function relativeName(name: string) {
  return name.replace(/^\.\//, '').replace(/\/$/, '');
}

// Review the archive as data without unpacking any sandbox entry onto the host.
export async function readSandboxSnapshot(archive: Buffer, textLimit: number) {
  if (archive.length < 1024 || archive.length % 512 || archive[0] !== 0x2e ||
      archive.toString('ascii', 257, 262) !== 'ustar') {
    throw new Problem(409, 'isolated_result_invalid');
  }

  return await new Promise<SandboxSnapshot>((resolve, reject) => {
    const files = new Map<string, string>();
    const modes = new Map<string, number>();
    const paths = new Set<string>();
    const links = new Set<string>();
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    const parser = new Parser({ strict: true, brotli: false, zstd: false, maxMetaEntrySize: 8192 });
    let root = false, eof = false, omitted = false, failed = false;
    let bytes = 0;
    const invalid = () => {
      failed = true;
      reject(new Problem(409, 'isolated_result_invalid'));
    };
    parser.on('error', invalid);
    parser.on('eof', () => { eof = true; });
    parser.on('ignoredEntry', () => { omitted = true; });
    parser.on('entry', entry => {
      if (failed) { entry.resume(); return; }
      if (entry.path === './' || entry.path === '.') {
        if (root || entry.type !== 'Directory') invalid();
        root = true;
        entry.resume();
        return;
      }
      const relative = relativeName(entry.path);
      if (!root) { invalid(); entry.resume(); return; }
      if (!isWorkspacePath(relative) || paths.size >= maxSnapshotEntries) {
        omitted = true;
        entry.resume();
        return;
      }
      if (paths.has(relative)) { invalid(); entry.resume(); return; }
      paths.add(relative);
      if (entry.type === 'Directory') { entry.resume(); return; }
      if (entry.type === 'Link') links.add(relativeName(entry.linkpath));
      if (entry.type !== 'File' || !Number.isSafeInteger(entry.size) || entry.size < 0 ||
          entry.size > INSPECTION_LIMIT || bytes + entry.size > textLimit) {
        omitted = true;
        entry.resume();
        return;
      }
      bytes += entry.size;
      const chunks: Buffer[] = [];
      entry.on('data', (chunk: Buffer) => chunks.push(chunk));
      entry.on('end', () => {
        const data = Buffer.concat(chunks);
        if (data.length !== entry.size) { invalid(); return; }
        if (data.includes(0)) { omitted = true; return; }
        try {
          files.set(relative, decoder.decode(data));
          if (entry.mode !== undefined && entry.mode !== null) modes.set(relative, entry.mode & 0o777);
        }
        catch { omitted = true; }
      });
      entry.resume();
    });
    parser.on('end', () => {
      if (!root || !eof) { invalid(); return; }
      if (failed) return;
      for (const linked of links) {
        files.delete(linked);
        modes.delete(linked);
      }
      resolve({ files, modes, omitted });
    });
    parser.end(archive);
  });
}
